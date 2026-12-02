// Safe base64 for Uint8Arrays — spread operator stack-overflows on large arrays
function uint8ToBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
}

// ========================
// WORKSPACES — data namespacing
// ========================
// Switching workspace swaps the entire vault: documents, trash, sync
// bookkeeping, share registry, activity log, and per-document history. Rather
// than threading a workspace argument through every storage call, every
// workspace-scoped localStorage key goes through wsKey() and every
// workspace-scoped GitHub path goes through wsPath().
//
// The DEFAULT workspace deliberately returns the original key/path UNCHANGED,
// so an existing vault keeps reading and writing exactly the storage it always
// has — nothing to migrate, nothing to rename, nothing to get wrong.
//
// Global (never namespaced): the GitHub token/repo settings, the master
// password verifier, KDF salt, recovery blob and hint (one password unlocks
// every workspace), UI preferences, and the workspace registry itself.
const WS_DEFAULT_ID = 'default';
const WS_ACTIVE_KEY = 'docvault_active_workspace';
const WS_REGISTRY_KEY = 'docvault_workspaces';
// Anchored, no dots or underscores: the id becomes part of a localStorage key
// and a GitHub path, so it must not be able to escape either namespace.
const WS_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

// DUPLICATED VERBATIM in js/state.js, js/actions-focus.js and
// js/actions-sharing.js. Assets ship with Cache-Control: max-age=600, so a
// fresh copy of one file can load beside a stale copy of another; a cross-file
// call would then throw, or — far worse — silently read and write a different
// workspace's data. Function declarations are redeclaration-safe, so every
// copy must stay byte-identical (tests/interaction-contract.test.mjs enforces
// it). Change one, change all four.
function wsKey(key) {
    let id;
    try { id = localStorage.getItem('docvault_active_workspace'); }
    catch (e) { return key; }
    if (!id || id === 'default' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) return key;
    return 'ws_' + id + '__' + key;
}

function activeWorkspaceId() {
    try {
        const id = localStorage.getItem(WS_ACTIVE_KEY);
        return (id && WS_ID_PATTERN.test(id)) ? id : WS_DEFAULT_ID;
    } catch (e) { return WS_DEFAULT_ID; }
}

// Workspace-scoped path inside the GitHub vault repo. Same rule as wsKey():
// the default workspace keeps the original layout, additional workspaces live
// under their own folder in the same repo, reached with the same token.
function wsPath(path) {
    const id = activeWorkspaceId();
    return id === WS_DEFAULT_ID ? path : 'workspaces/' + id + '/' + path;
}

// Every workspace id that currently exists, default first. Used by operations
// that must cover the whole browser rather than just the active workspace
// (changing the master password, resetting the vault).
function workspaceIds() {
    const ids = [WS_DEFAULT_ID];
    try {
        const stored = JSON.parse(localStorage.getItem(WS_REGISTRY_KEY) || '[]');
        if (Array.isArray(stored)) {
            stored.forEach(entry => {
                const id = entry && entry.id;
                if (typeof id === 'string' && WS_ID_PATTERN.test(id) && !ids.includes(id)) ids.push(id);
            });
        }
    } catch (e) { /* An unreadable registry still leaves the default workspace. */ }
    return ids;
}

function wsKeyFor(workspaceId, key) {
    return workspaceId === WS_DEFAULT_ID ? key : 'ws_' + workspaceId + '__' + key;
}

window.wsKey = wsKey;
window.wsPath = wsPath;
window.wsKeyFor = wsKeyFor;
window.workspaceIds = workspaceIds;
window.activeWorkspaceId = activeWorkspaceId;
window.WS_DEFAULT_ID = WS_DEFAULT_ID;
window.WS_ACTIVE_KEY = WS_ACTIVE_KEY;
window.WS_REGISTRY_KEY = WS_REGISTRY_KEY;
window.WS_ID_PATTERN = WS_ID_PATTERN;

// ========================
// VAULT — AES-256-GCM + PBKDF2 encryption
// Fixed salt enables same password → same key across devices (required for GitHub sync)
// ========================
const LegacyVault = {
    PREFIX: 'ENC:',
    SALT: new TextEncoder().encode('docvault-kdf-v1'),

    async _key(password) {
        const raw = await crypto.subtle.importKey(
            'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']
        );
        return crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt: this.SALT, iterations: 100000, hash: 'SHA-256' },
            raw,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
    },

    isEncrypted(s) {
        return typeof s === 'string' && s.startsWith(this.PREFIX);
    },

    async encrypt(data, password) {
        const key = await this._key(password);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const plain = new TextEncoder().encode(JSON.stringify(data));
        const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
        const buf = new Uint8Array(12 + cipher.byteLength);
        buf.set(iv);
        buf.set(new Uint8Array(cipher), 12);
        return this.PREFIX + uint8ToBase64(buf);
    },

    async decrypt(encStr, password) {
        if (!this.isEncrypted(encStr)) throw new Error('Not encrypted');
        const key = await this._key(password);
        const buf = Uint8Array.from(atob(encStr.slice(this.PREFIX.length).trim()), c => c.charCodeAt(0));
        const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12)
        );
        const decStr = new TextDecoder().decode(plain);
        try {
            let parsed = JSON.parse(decStr);
            if (typeof parsed === 'string') parsed = JSON.parse(parsed); // recover from double stringify bug
            return parsed;
        } catch(e) {
            return decStr; // fallback for non-JSON content if any
        }
    }
};

// V2 envelopes are self-describing: PBKDF2 work factor, per-vault salt,
// fresh AES-GCM IV, and authenticated ciphertext travel together.
const Vault = {
    LEGACY_PREFIX: 'ENC:',
    PREFIX: 'DV2:',
    SALT_KEY: 'docvault_kdf_salt_v2',
    ITERATIONS: 600000,
    MAX_ITERATIONS: 2000000,
    SALT_BYTES: 16,
    IV_BYTES: 12,
    _keyCache: null,

    _bytesToBase64(bytes) {
        return uint8ToBase64(bytes);
    },

    _base64ToBytes(value) {
        if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid encrypted envelope');
        let decoded;
        try { decoded = atob(value.trim()); }
        catch { throw new Error('Invalid encrypted envelope'); }
        return Uint8Array.from(decoded, char => char.charCodeAt(0));
    },

    _parsePlain(bytes) {
        const decoded = new TextDecoder().decode(bytes);
        try {
            const parsed = JSON.parse(decoded);
            if (typeof parsed !== 'string') return parsed;
            try {
                const nested = JSON.parse(parsed);
                return nested && typeof nested === 'object' ? nested : parsed;
            } catch { return parsed; }
        } catch { return decoded; }
    },

    _sameValue(left, right) {
        return JSON.stringify(left) === JSON.stringify(right);
    },

    _storedSalt() {
        try {
            const encoded = localStorage.getItem(this.SALT_KEY);
            if (!encoded) return null;
            const salt = this._base64ToBytes(encoded);
            return salt.length === this.SALT_BYTES ? salt : null;
        } catch { return null; }
    },

    _rememberSalt(salt) {
        if (!(salt instanceof Uint8Array) || salt.length !== this.SALT_BYTES) return;
        try {
            const encoded = this._bytesToBase64(salt);
            if (localStorage.getItem(this.SALT_KEY) !== encoded) localStorage.setItem(this.SALT_KEY, encoded);
        } catch { /* The envelope still carries the salt if storage is unavailable. */ }
    },

    _getOrCreateSalt() {
        const stored = this._storedSalt();
        if (stored) return stored;
        const salt = crypto.getRandomValues(new Uint8Array(this.SALT_BYTES));
        this._rememberSalt(salt);
        return salt;
    },

    clearKeyCache() {
        this._keyCache = null;
    },

    async _deriveKey(password, salt, iterations) {
        const saltId = this._bytesToBase64(salt);
        const cached = this._keyCache;
        if (cached && cached.password === password && cached.saltId === saltId && cached.iterations === iterations) {
            return cached.key;
        }
        const material = await crypto.subtle.importKey(
            'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']
        );
        const key = await crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
            material,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
        this._keyCache = { password, saltId, iterations, key };
        return key;
    },

    getVersion(value) {
        if (typeof value !== 'string') return 0;
        if (value.startsWith(this.PREFIX)) return 2;
        if (value.startsWith(this.LEGACY_PREFIX)) return 1;
        return 0;
    },

    isEncrypted(value) {
        return this.getVersion(value) > 0;
    },

    _parseV2(value) {
        if (this.getVersion(value) !== 2) throw new Error('Not a V2 encrypted envelope');
        const bytes = this._base64ToBytes(value.slice(this.PREFIX.length));
        const headerLength = 4 + this.SALT_BYTES;
        const minimumLength = headerLength + this.IV_BYTES + 16;
        if (bytes.length < minimumLength) throw new Error('Invalid V2 encrypted envelope');
        const iterations = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, false);
        if (iterations < this.ITERATIONS || iterations > this.MAX_ITERATIONS) {
            throw new Error('Unsupported V2 KDF work factor');
        }
        return {
            iterations,
            header: bytes.slice(0, headerLength),
            saltBytes: bytes.slice(4, headerLength),
            ivBytes: bytes.slice(headerLength, headerLength + this.IV_BYTES),
            cipherBytes: bytes.slice(headerLength + this.IV_BYTES)
        };
    },

    getInfo(value) {
        const version = this.getVersion(value);
        if (version === 1) {
            const bytes = this._base64ToBytes(value.slice(this.LEGACY_PREFIX.length));
            if (bytes.length < this.IV_BYTES + 16) throw new Error('Invalid V1 encrypted envelope');
            return {
                version: 1,
                iterations: 100000,
                salt: this._bytesToBase64(LegacyVault.SALT),
                iv: this._bytesToBase64(bytes.slice(0, this.IV_BYTES))
            };
        }
        if (version === 2) {
            const parsed = this._parseV2(value);
            return {
                version: 2,
                iterations: parsed.iterations,
                salt: this._bytesToBase64(parsed.saltBytes),
                iv: this._bytesToBase64(parsed.ivBytes)
            };
        }
        throw new Error('Not encrypted');
    },

    async encrypt(data, password) {
        const salt = this._getOrCreateSalt();
        const iv = crypto.getRandomValues(new Uint8Array(this.IV_BYTES));
        const header = new Uint8Array(4 + this.SALT_BYTES);
        new DataView(header.buffer).setUint32(0, this.ITERATIONS, false);
        header.set(salt, 4);
        const key = await this._deriveKey(password, salt, this.ITERATIONS);
        const plain = new TextEncoder().encode(JSON.stringify(data));
        const cipher = new Uint8Array(await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv, additionalData: header }, key, plain
        ));
        const envelope = new Uint8Array(header.length + iv.length + cipher.length);
        envelope.set(header);
        envelope.set(iv, header.length);
        envelope.set(cipher, header.length + iv.length);
        return this.PREFIX + this._bytesToBase64(envelope);
    },

    async decrypt(encrypted, password) {
        const version = this.getVersion(encrypted);
        if (version === 1) {
            const bytes = this._base64ToBytes(encrypted.slice(this.LEGACY_PREFIX.length));
            if (bytes.length < this.IV_BYTES + 16) throw new Error('Invalid V1 encrypted envelope');
            const key = await LegacyVault._key(password);
            const plain = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: bytes.slice(0, this.IV_BYTES) },
                key,
                bytes.slice(this.IV_BYTES)
            );
            const decoded = new TextDecoder().decode(plain);
            try {
                const parsed = JSON.parse(decoded);
                if (typeof parsed !== 'string') return parsed;
                try {
                    const nested = JSON.parse(parsed);
                    return nested && typeof nested === 'object' ? nested : parsed;
                } catch { return parsed; }
            } catch { return decoded; }
        }
        if (version === 2) {
            const parsed = this._parseV2(encrypted);
            const key = await this._deriveKey(password, parsed.saltBytes, parsed.iterations);
            const plain = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: parsed.ivBytes, additionalData: parsed.header },
                key,
                parsed.cipherBytes
            );
            this._rememberSalt(parsed.saltBytes);
            return this._parsePlain(new Uint8Array(plain));
        }
        throw new Error('Not encrypted');
    },

    async encryptVerified(data, password) {
        const ciphertext = await this.encrypt(data, password);
        const verified = await this.decrypt(ciphertext, password);
        if (!this._sameValue(data, verified)) throw new Error('Vault V2 verification failed');
        return ciphertext;
    },

    async migrate(encrypted, password) {
        const version = this.getVersion(encrypted);
        if (!version) throw new Error('Not encrypted');
        const data = await this.decrypt(encrypted, password);
        if (version === 2) return { data, ciphertext: encrypted, migrated: false, version: 2 };
        const ciphertext = await this.encryptVerified(data, password);
        return { data, ciphertext, migrated: true, version: 2 };
    }
};
window.Vault = Vault;

// ========================
// GITHUB DATA SYNC
// ========================
const GitHubSync = {
    // Hardcoded vault repo — same on every device, no config needed
    DEFAULTS: { owner: 'dustin-nkd', repo: 'docvault-assets', branch: 'main' },

    // Workspace-scoped: each workspace owns its own vault files and its own
    // sha/fingerprint bookkeeping. Getting this wrong is the one change here
    // that could destroy data — a shared sha cache would let a push for one
    // workspace overwrite another workspace's shard.
    DATA_PATH_BASE: 'database/docvault-data.json',
    get DATA_PATH() { return wsPath(this.DATA_PATH_BASE); },
    get SHA_KEY() { return wsKey('github_data_sha'); },
    // Global: one token, one repo, shared by every workspace.
    SETTINGS_KEY: 'github_settings',
    // The PAT cannot live in localStorage alone — a new browser or an incognito
    // window starts empty and then cannot push. It also cannot travel in the
    // plaintext vault config, because that file is in a public repo. This one
    // global file holds the token encrypted with the master password. Not
    // workspace-scoped: there is one token for every workspace.
    SEALED_TOKEN_PATH: 'database/sealed-token.json',
    SEALED_TOKEN_SHA_KEY: 'github_sealed_token_sha',

    _pwd() {
        return sessionStorage.getItem('docvault_pwd') || null;
    },

    // Strip sensitive secrets (PAT) before pushing configuration to remote repository.
    // The token has its own encrypted file (see publishSealedToken). Putting it
    // in cfg would publish it in plaintext whenever the vault has no password.
    _sanitizeRemoteConfig(cfg) {
        if (!cfg || typeof cfg !== 'object') return null;
        const sanitized = { ...cfg };
        delete sanitized.token;
        return sanitized;
    },

    // Public read of one repo file. No Authorization header: a fresh browser
    // does not have a token yet, and a bad Authorization header makes GitHub
    // reject even a public file.
    async _fetchPublicContents(path) {
        const { owner, repo, branch } = this.DEFAULTS;
        const url = `https://api.github.com/repos/${owner}/${repo}/contents/${path}?ref=${branch || 'main'}`;
        try {
            const res = await fetch(url, { headers: { 'Accept': 'application/vnd.github+json' } });
            if (!res.ok) return null;
            const data = await res.json();
            return { sha: data.sha || '', raw: this._b64decode(data.content || '') };
        } catch (e) {
            return null;
        }
    },

    // Decrypt the sealed PAT. Returns '' when there is no master password, the
    // file is missing, or the file is plaintext — a plaintext token in a public
    // repo is never adopted.
    async readSealedToken() {
        const pwd = this._pwd();
        if (!pwd) return '';
        const file = await this._fetchPublicContents(this.SEALED_TOKEN_PATH);
        if (!file || !file.raw) return '';
        if (file.sha) {
            try { localStorage.setItem(this.SEALED_TOKEN_SHA_KEY, file.sha); } catch (e) { /* sha is only an optimization */ }
        }
        if (!Vault.isEncrypted(file.raw)) return '';
        try {
            const payload = await Vault.decrypt(file.raw, pwd);
            return (payload && typeof payload.token === 'string') ? payload.token : '';
        } catch (e) {
            return '';
        }
    },

    // Encrypt the current PAT into the vault repo so another browser can restore
    // it after the same master password is entered. No-op without a password:
    // there is then no key that can hide the token from the public repo.
    async publishSealedToken() {
        const pwd = this._pwd();
        const settings = await this.getSettings();
        if (!pwd || !settings || !settings.token) return false;
        try {
            const remoteToken = await this.readSealedToken();
            if (remoteToken === settings.token) return true;
            const content = this._b64encode(await Vault.encrypt({ token: settings.token }, pwd));
            const put = async (sha) => {
                const body = {
                    message: `DocVault seal token ${new Date().toISOString()}`,
                    content,
                    branch: settings.branch || 'main'
                };
                if (sha) body.sha = sha;
                const url = `https://api.github.com/repos/${settings.owner}/${settings.repo}/contents/${this.SEALED_TOKEN_PATH}`;
                return fetch(url, { method: 'PUT', headers: this._headers(settings.token), body: JSON.stringify(body) });
            };
            let sha = localStorage.getItem(this.SEALED_TOKEN_SHA_KEY) || '';
            let res = await put(sha);
            if (!res.ok && (res.status === 409 || res.status === 422 || !sha)) {
                const file = await this._fetchPublicContents(this.SEALED_TOKEN_PATH);
                if (file && file.sha && file.sha !== sha) res = await put(file.sha);
            }
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.message || `GitHub seal error: ${res.status}`);
            }
            const data = await res.json();
            if (data.content && data.content.sha) localStorage.setItem(this.SEALED_TOKEN_SHA_KEY, data.content.sha);
            return true;
        } catch (e) {
            console.warn('[GitHubSync] could not publish the sealed token:', e);
            return false;
        }
    },

    // Remove the sealed copy. Called while the local token is still available,
    // because the delete needs it to authenticate. Returns true when there is
    // nothing left to revoke.
    async revokeSealedToken() {
        const settings = await this.getSettings();
        if (!settings || !settings.token) return true;
        try {
            const file = await this._fetchPublicContents(this.SEALED_TOKEN_PATH);
            if (!file || !file.sha) {
                localStorage.removeItem(this.SEALED_TOKEN_SHA_KEY);
                return true;
            }
            const url = `https://api.github.com/repos/${settings.owner}/${settings.repo}/contents/${this.SEALED_TOKEN_PATH}`;
            const res = await fetch(url, {
                method: 'DELETE',
                headers: this._headers(settings.token),
                body: JSON.stringify({
                    message: 'DocVault revoke sealed token',
                    sha: file.sha,
                    branch: settings.branch || 'main'
                })
            });
            if (!res.ok && res.status !== 404) {
                console.warn('[GitHubSync] could not revoke the sealed token:', res.status);
                return false;
            }
            localStorage.removeItem(this.SEALED_TOKEN_SHA_KEY);
            return true;
        } catch (e) {
            console.warn('[GitHubSync] could not revoke the sealed token:', e);
            return false;
        }
    },

    // Returns merged settings: hardcoded defaults + stored overrides (token from stored)
    async getSettings() {
        const raw = localStorage.getItem(this.SETTINGS_KEY);
        let stored = null;
        if (raw) {
            try {
                if (Vault.isEncrypted(raw)) {
                    const pwd = this._pwd();
                    stored = pwd ? await Vault.decrypt(raw, pwd) : null;
                    if (pwd && Vault.getVersion(raw) === 1) {
                        try {
                            const upgraded = await Vault.encryptVerified(stored, pwd);
                            localStorage.setItem(this.SETTINGS_KEY, upgraded);
                        } catch (migrationError) {
                            console.warn('GitHub settings remain on Vault V1; migration will retry.', migrationError);
                        }
                    }
                } else {
                    stored = JSON.parse(raw);
                    const pwd = this._pwd();
                    if (pwd && stored && typeof stored === 'object') {
                        try {
                            const upgraded = await Vault.encryptVerified(stored, pwd);
                            localStorage.setItem(this.SETTINGS_KEY, upgraded);
                        } catch (migrationError) {
                            console.warn('Could not auto-encrypt plaintext GitHub settings:', migrationError);
                        }
                    }
                }
            } catch(e) { stored = null; }
        }
        // Merge: defaults for owner/repo/branch/path, stored for token
        return { ...this.DEFAULTS, ...(stored || {}) };
    },

    async saveSettings(settings) {
        const previous = await this.getSettings();
        const pwd = this._pwd();
        const value = pwd
            ? await Vault.encryptVerified(settings, pwd)
            : JSON.stringify(settings);
        localStorage.setItem(this.SETTINGS_KEY, value);
        const next = { ...this.DEFAULTS, ...(settings || {}) };
        const targetChanged = ['owner', 'repo', 'branch'].some(key => previous?.[key] !== next[key]);
        if (targetChanged) this._resetRemoteCaches();
    },

    clearSettings() {
        localStorage.removeItem(this.SETTINGS_KEY);
        localStorage.removeItem(this.SEALED_TOKEN_SHA_KEY);
        this._resetRemoteCaches();
    },

    // Only needs a token — owner/repo are hardcoded defaults
    async isConfigured() {
        const s = await this.getSettings();
        return !!(s && s.token);
    },

    _headers(token) {
        return {
            'Authorization': `token ${token}`,
            'Accept': 'application/vnd.github+json',
            'Content-Type': 'application/json'
        };
    },

    // Parse raw content string → {docs, cfg, deletedIds, vaultEncrypted}
    // Handles: new envelope {v, rb, hint}, old encrypted string, old plain JSON.
    // vaultEncrypted is true only when the inner payload was ciphertext, so a
    // token inside cfg was not readable by someone who merely downloaded the file.
    // Side effect: restores lock-screen security metadata from remote data.
    async _parseContent(content) {
        const pwd = this._pwd();
        let vaultContent = content;
        let recoveryBlob = null;
        let passwordHint = '';
        let hasPasswordHint = false;

        // Detect new envelope format: { v: "<vault>", rb: "<recovery_blob_or_null>", hint: "<password_hint_or_null>" }
        if (!Vault.isEncrypted(content)) {
            try {
                const outer = JSON.parse(content);
                if (outer && typeof outer === 'object' && 'v' in outer) {
                    vaultContent = outer.v;
                    recoveryBlob = outer.rb || null;
                    if (Object.prototype.hasOwnProperty.call(outer, 'hint')) {
                        hasPasswordHint = true;
                        passwordHint = typeof outer.hint === 'string' ? outer.hint : '';
                    }
                }
            } catch(e) { /* old plain-array format — fall through */ }
        }

        // Restore security metadata to localStorage so lock-screen recovery works cross-device.
        if (recoveryBlob) {
            localStorage.setItem(LocalAuth.RECOVERY_KEY, recoveryBlob);
        }
        // Only adopt a NON-EMPTY remote hint. An empty/null remote hint means the
        // owner chose not to sync it (US-102) — it must not wipe this device's own
        // local hint, it only signals the public copy has been cleared.
        if (hasPasswordHint && passwordHint && window.LocalAuth) {
            LocalAuth.setHint(passwordHint);
        }

        const vaultEncrypted = Vault.isEncrypted(vaultContent);
        let payload;
        if (vaultEncrypted) {
            if (!pwd) throw new Error('Vault is locked');
            payload = await Vault.decrypt(vaultContent, pwd);
        } else {
            payload = JSON.parse(vaultContent);
        }
        if (Array.isArray(payload)) return { docs: payload, cfg: null, deletedIds: [], vaultEncrypted }; // old format
        return { docs: payload.docs || [], cfg: payload.cfg || null, deletedIds: payload.deletedIds || [], vaultEncrypted };
    },

    // Encode docs + cfg for GitHub API (base64 of UTF-8 file content).
    // Wraps the vault in an envelope so the recovery blob can be fetched without decryption.
    // Soft-deleted docs (status='deleted') are kept on GitHub for 30 days so trash syncs across devices.
    // After 30 days they are auto-purged and their IDs added to deletedIds (tombstone).
    _getLocalSecurityMeta() {
        // The password hint is only synced to the (public) repo when the user has
        // explicitly opted in (US-102). When opted out we send '' so the remote copy
        // is cleared without touching this device's local hint.
        const syncHint = window.LocalAuth && LocalAuth.isHintSyncEnabled && LocalAuth.isHintSyncEnabled();
        return {
            recoveryBlob: window.LocalAuth ? (localStorage.getItem(LocalAuth.RECOVERY_KEY) || null) : null,
            passwordHint: (syncHint && LocalAuth.getHint) ? LocalAuth.getHint() : ''
        };
    },

    _applySecurityMeta(meta) {
        if (!meta || !window.LocalAuth) return;
        if (meta.recoveryBlob) {
            localStorage.setItem(LocalAuth.RECOVERY_KEY, meta.recoveryBlob);
        }
        // Only a non-empty hint is applied locally (see _parseContent); an empty
        // hint clears only the remote copy, never the local one.
        if (meta.passwordHint) {
            LocalAuth.setHint(meta.passwordHint);
        }
    },

    async _encode(docs, securityMeta = null) {
        const pwd = this._pwd();
        const cfg = await this.getSettings();
        const meta = securityMeta || this._getLocalSecurityMeta();
        const TRASH_TTL = 30 * 24 * 60 * 60 * 1000;
        const autoPurgedIds = [];
        const activeDocs = docs.filter(d => {
            if (d.status !== 'deleted') return true;
            const age = Date.now() - (d.deletedAt || 0);
            if (age >= TRASH_TTL) { autoPurgedIds.push(d.id); return false; }
            return true;
        });
        if (autoPurgedIds.length > 0 && DocStorage) {
            await DocStorage.addDeletedIds(autoPurgedIds);
        }
        // Re-encrypt credential passwords that were decrypted in memory before pushing
        const safeDocs = DocStorage ? await DocStorage._encryptCredPasswords(activeDocs, pwd) : activeDocs;
        const resurrected = (DocStorage && typeof DocStorage._getLocalResurrectedIds === 'function') ? DocStorage._getLocalResurrectedIds() : new Set();
        const deletedIds = (DocStorage && typeof DocStorage._getLocalDeletedIds === 'function') ? [...DocStorage._getLocalDeletedIds()].filter(id => !resurrected.has(id)) : [];
        const wrapper = { docs: safeDocs, cfg: this._sanitizeRemoteConfig(cfg), deletedIds };
        const vaultContent = pwd
            ? await Vault.encrypt(wrapper, pwd)
            : JSON.stringify(wrapper, null, 2);
        // Envelope: vault + lock-screen security metadata.
        const envelope = JSON.stringify({
            v: vaultContent,
            rb: meta.recoveryBlob || null,
            hint: meta.passwordHint || null
        });
        return btoa(unescape(encodeURIComponent(envelope)));
    },

    // Decode GitHub API base64 content → {docs, cfg}
    async _decode(b64) {
        const content = decodeURIComponent(escape(atob(b64.replace(/\n/g, ''))));
        return this._parseContent(content);
    },

    // Fetch lock-screen metadata from the public GitHub repo -- no auth or decryption needed.
    // Used on new devices to show hint/recovery before the vault is configured.
    // Reads the DEFAULT workspace's file on purpose: one master password
    // unlocks every workspace, so the hint and recovery blob are global. The
    // lock screen also runs before any workspace is meaningfully active.
    async fetchSecurityMetaPublic() {
        const { owner, repo, branch } = this.DEFAULTS;
        const url = `https://api.github.com/repos/${owner}/${repo}/contents/${this.DATA_PATH_BASE}?ref=${branch || 'main'}`;
        try {
            const res = await fetch(url, { headers: { 'Accept': 'application/vnd.github+json' } });
            if (!res.ok) return null;
            const data = await res.json();
            const content = decodeURIComponent(escape(atob(data.content.replace(/\n/g, ''))));
            const outer = JSON.parse(content);
            if (!outer || typeof outer !== 'object' || !('v' in outer)) return null;
            const meta = {
                recoveryBlob: outer.rb || null
            };
            if (Object.prototype.hasOwnProperty.call(outer, 'hint')) {
                meta.passwordHint = typeof outer.hint === 'string' ? outer.hint : '';
            }
            return meta;
        } catch(e) { return null; }
    },

    async fetchRecoveryBlobPublic() {
        const meta = await this.fetchSecurityMetaPublic();
        return meta ? meta.recoveryBlob : null;
    },

    // Fetch via GitHub API (no auth needed for public repos) — avoids raw CDN 5-min cache
    async fetchPublic(owner, repo, branch) {
        const url = `https://api.github.com/repos/${owner}/${repo}/contents/${this.DATA_PATH}?ref=${branch || 'main'}`;
        try {
            const res = await fetch(url, { headers: { 'Accept': 'application/vnd.github+json' } });
            if (!res.ok) return null;
            const data = await res.json();
            localStorage.setItem(this.SHA_KEY, data.sha);
            const result = await this._decode(data.content);
            return result;
        } catch(e) {
            console.error('[GitHubSync] public fetch failed:', e);
            return null;
        }
    },

    // Bootstrap a new device: fetch data + embedded cfg, save settings locally
    // For public repos: only owner+repo needed (no token)
    // For private repos: token required
    async bootstrap(owner, repo, branch, token) {
        branch = branch || 'main';

        // Try without token first (public repo)
        let result = await this.fetchPublic(owner, repo, branch);

        // A fresh browser has an empty localStorage. Restore the PAT from the
        // sealed file once the master password is in this session. If that file
        // was never published, the legacy vault ciphertext still carries the
        // token from before remote cfg was stripped. Accept that copy only when
        // the payload was encrypted — a plaintext cfg.token is world-readable
        // and must not be adopted.
        let sealedToken = '';
        if (!token && this._pwd()) sealedToken = await this.readSealedToken();
        const encryptedCfgToken = (result && result.vaultEncrypted && result.cfg && typeof result.cfg.token === 'string')
            ? result.cfg.token
            : '';
        const authToken = token || sealedToken || encryptedCfgToken || '';

        // Fallback: try with token (private repo or auth required)
        if (!result && authToken) {
            const tempSettings = { owner, repo, branch, token: authToken };
            await this.saveSettings(tempSettings);
            result = await this.pull();
            if (!result) result = await this.pullSharded();
            if (!result) {
                this.clearSettings();
                return false;
            }
        }

        if (!result) return false;

        const { docs, cfg } = result;

        // Use embedded cfg if available, else build minimal one from inputs.
        // authToken is the only token allowed in: the one this device was given,
        // the one decrypted from the sealed file, or the one carried inside
        // an encrypted vault payload.
        const safeCfg = this._sanitizeRemoteConfig(cfg) || {};
        const finalCfg = { ...safeCfg, owner: (cfg && cfg.owner) || owner, repo: (cfg && cfg.repo) || repo, branch: (cfg && cfg.branch) || branch, token: authToken };
        await this.saveSettings(finalCfg);

        // Save docs locally
        if (docs && docs.length > 0) {
            await DocStorage._saveLocal(docs);
        }

        return true;
    },

    async pull() {
        const s = await this.getSettings();
        if (!s) return null;

        const url = `https://api.github.com/repos/${s.owner}/${s.repo}/contents/${this.DATA_PATH}?ref=${s.branch || 'main'}`;
        try {
            const res = await fetch(url, { headers: this._headers(s.token) });
            if (res.status === 404) return null;
            if (!res.ok) throw new Error(`GitHub pull error: ${res.status}`);

            const data = await res.json();
            localStorage.setItem(this.SHA_KEY, data.sha);
            const { docs, deletedIds } = await this._decode(data.content);
            return { docs, deletedIds: deletedIds || [] };
        } catch(e) {
            console.error('[GitHubSync] pull failed:', e);
            return null;
        }
    },

    async push(docs, retryOnConflict = true, options = {}) {
        const s = await this.getSettings();
        if (!s) return;
        const securityMeta = options.securityMeta || null;

        const sha = localStorage.getItem(this.SHA_KEY);
        const body = {
            message: `DocVault sync ${new Date().toISOString()}`,
            content: await this._encode(docs, securityMeta),
            branch: s.branch || 'main'
        };
        if (sha) body.sha = sha;

        const url = `https://api.github.com/repos/${s.owner}/${s.repo}/contents/${this.DATA_PATH}`;
        try {
            const res = await fetch(url, {
                method: 'PUT',
                headers: this._headers(s.token),
                body: JSON.stringify(body)
            });

            if ((res.status === 409 || res.status === 422) && retryOnConflict) {
                console.warn(`[GitHubSync] status ${res.status}, pulling latest SHA before retry...`);
                const remote = await this.pull();
                if (remote) {
                    const remoteDocs = remote.docs || remote;
                    const resurrected = DocStorage ? DocStorage._getLocalResurrectedIds() : new Set();
                    const remoteDeletedIds = (remote.deletedIds || []).filter(id => !resurrected.has(id));
                    const localDeletedIds = DocStorage._getLocalDeletedIds();
                    resurrected.forEach(id => localDeletedIds.delete(id));
                    const allDeletedIds = new Set([...localDeletedIds, ...remoteDeletedIds]);
                    if (allDeletedIds.size > localDeletedIds.size) {
                        DocStorage._saveLocalDeletedIds(allDeletedIds);
                    }
                    const merged = DocStorage._merge(docs, remoteDocs, allDeletedIds);
                    await DocStorage._saveLocal(merged);
                    if (DocStorage && DocStorage.clearResurrectedIds) await DocStorage.clearResurrectedIds();
                    return this.push(merged, false, options);
                }
                return this.push(docs, false, options);
            }

            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.message || `GitHub push error: ${res.status}`);
            }

            const data = await res.json();
            localStorage.setItem(this.SHA_KEY, data.content.sha);
            if (securityMeta) this._applySecurityMeta(securityMeta);
            if (DocStorage && DocStorage.clearResurrectedIds) await DocStorage.clearResurrectedIds();
            console.log('[GitHubSync] push OK');
        } catch(e) {
            console.error('[GitHubSync] push failed:', e);
            throw e;
        }
    },

    // ========================
    // SHARDED SYNC (Sprint 23 — incremental sync)
    // ========================
    // push()/pull() above re-upload the ENTIRE vault as one file on every
    // single save, regardless of how many docs actually changed. This splits
    // the vault into SHARD_COUNT fixed files (docs bucketed by a stable hash
    // of their id) so a save only needs to re-upload the shard(s) that
    // actually changed, and two devices only collide if they touch a doc in
    // the SAME shard concurrently (vs. today: ANY two concurrent saves
    // collide, regardless of what they touched).
    //
    // Deliberately additive and NOT wired into DocStorage.save()/getAll()
    // yet — DATA_PATH (the old single file) is never read, written, or
    // deleted by any method below. migrateToSharded() / verifyShardedMigration()
    // are meant to be run manually (see js/actions-settings.js window.testShardedSync)
    // to prove correctness against a real vault before anything switches over.
    SHARD_COUNT: 16,
    get SHARDS_DIR() { return wsPath('database/shards'); },
    get META_PATH() { return wsPath('database/vault-meta.json'); },
    get SHARD_SHA_PREFIX() { return wsKey('github_shard_sha_'); },
    get SHARD_FP_PREFIX() { return wsKey('github_shard_fp_'); },
    get META_SHA_KEY() { return wsKey('github_meta_sha'); },
    get META_FP_KEY() { return wsKey('github_meta_fp'); },
    // Cleared by switchWorkspace(): a workspace that has never been pushed is
    // not sharded remotely, and inheriting `true` from the previous workspace
    // would send its first save down the sharded path against missing files.
    _remoteSharded: false,

    _shardIndex(id) {
        let h = 0;
        const s = String(id);
        for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
        return Math.abs(h) % this.SHARD_COUNT;
    },

    _shardPath(i) { return `${this.SHARDS_DIR}/shard-${i}.json`; },

    _groupByShard(docs) {
        const shards = Array.from({ length: this.SHARD_COUNT }, () => []);
        (docs || []).forEach(d => shards[this._shardIndex(d.id)].push(d));
        return shards;
    },

    // Deterministic fingerprint of a shard's PLAINTEXT content, used to skip
    // re-uploading (and re-encrypting) shards that didn't change. Can't
    // fingerprint the ciphertext — AES-GCM's random IV means identical
    // plaintext never produces identical ciphertext twice.
    _shardFingerprint(shardDocs) {
        return shardDocs.map(d => `${d.id}:${Math.max(Number(d.updatedAt) || 0, Number(d.focusWorkflowUpdatedAt) || 0)}`).sort().join('|');
    },

    async _metaFingerprint(meta) {
        const bytes = new TextEncoder().encode(JSON.stringify(meta));
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    },

    _cacheMetaFingerprint(fingerprint) {
        try { localStorage.setItem(this.META_FP_KEY, fingerprint); }
        catch (e) { console.warn('Could not cache sync metadata fingerprint:', e); }
    },

    _resetRemoteCaches() {
        this._remoteSharded = false;
        [this.SHA_KEY, this.META_SHA_KEY, this.META_FP_KEY].forEach(key => localStorage.removeItem(key));
        for (let i = 0; i < this.SHARD_COUNT; i++) {
            localStorage.removeItem(this.SHARD_SHA_PREFIX + i);
            localStorage.removeItem(this.SHARD_FP_PREFIX + i);
        }
    },

    // Same prep _encode() does (30-day trash TTL auto-purge + credential
    // password double-encryption) but run ONCE over the full doc list before
    // sharding, instead of duplicated per-shard.
    async _prepDocsForShards(docs) {
        const pwd = this._pwd();
        const TRASH_TTL = 30 * 24 * 60 * 60 * 1000;
        const autoPurgedIds = [];
        const activeDocs = docs.filter(d => {
            if (d.status !== 'deleted') return true;
            const age = Date.now() - (d.deletedAt || 0);
            if (age >= TRASH_TTL) { autoPurgedIds.push(d.id); return false; }
            return true;
        });
        if (autoPurgedIds.length > 0 && DocStorage) await DocStorage.addDeletedIds(autoPurgedIds);
        return DocStorage ? await DocStorage._encryptCredPasswords(activeDocs, pwd) : activeDocs;
    },

    async _getFile(path, settings) {
        const url = `https://api.github.com/repos/${settings.owner}/${settings.repo}/contents/${path}?ref=${settings.branch || 'main'}`;
        const res = await fetch(url, { headers: this._headers(settings.token) });
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`GitHub fetch error (${path}): ${res.status}`);
        return res.json(); // { content, sha, ... }
    },

    // ONE call listing every file's current sha in the repo (git tree API),
    // so pullSharded() can tell which shards actually changed since the
    // last pull without fetching+decrypting all of them first. Returns
    // {path: sha} or null on failure (caller falls back to the slower path).
    async _getTree(settings) {
        try {
            const url = `https://api.github.com/repos/${settings.owner}/${settings.repo}/git/trees/${settings.branch || 'main'}?recursive=1`;
            const res = await fetch(url, { headers: this._headers(settings.token) });
            if (!res.ok) return null;
            const data = await res.json();
            const map = {};
            (data.tree || []).forEach(entry => { if (entry.type === 'blob') map[entry.path] = entry.sha; });
            return map;
        } catch (e) { return null; }
    },

    _b64encode(str) { return btoa(unescape(encodeURIComponent(str))); },
    _b64decode(b64) { return decodeURIComponent(escape(atob(b64.replace(/\n/g, '')))); },

    async _decodePayload(raw, pwd) {
        if (Vault.isEncrypted(raw)) {
            if (!pwd) throw new Error('Vault is locked');
            return await Vault.decrypt(raw, pwd);
        }
        return JSON.parse(raw);
    },

    // Writes `payload` to `path`. On a sha conflict (someone else wrote this
    // exact file since we last read it — the ONLY case two devices actually
    // collide in the sharded model, since it's scoped to one shard instead
    // of the whole vault), fetches what's currently there, merges it with
    // our local payload via `mergeFn`, and retries once with the merged
    // result — instead of blindly overwriting with stale local content,
    // which would silently drop the other device's edit. Mirrors legacy
    // push()'s pull-merge-retry, just scoped per-file. Returns the payload
    // that actually ended up written (== local payload if no conflict
    // occurred, or the merged one if it did) so the caller can update its
    // fingerprint cache / local doc state to match what's really on GitHub.
    async _putWithMerge(path, settings, shaKey, pwd, localPayload, mergeFn) {
        let sha = localStorage.getItem(shaKey);
        let payload = localPayload;
        for (let attempt = 0; attempt < 2; attempt++) {
            const content = pwd ? await Vault.encrypt(payload, pwd) : JSON.stringify(payload);
            const body = { message: `DocVault sync ${new Date().toISOString()}`, content: this._b64encode(content), branch: settings.branch || 'main' };
            if (sha) body.sha = sha;
            const url = `https://api.github.com/repos/${settings.owner}/${settings.repo}/contents/${path}`;
            const res = await fetch(url, { method: 'PUT', headers: this._headers(settings.token), body: JSON.stringify(body) });

            if ((res.status === 409 || res.status === 422) && attempt === 0) {
                const remoteFile = await this._getFile(path, settings);
                if (remoteFile) {
                    sha = remoteFile.sha;
                    const remotePayload = await this._decodePayload(this._b64decode(remoteFile.content), pwd);
                    payload = mergeFn(localPayload, remotePayload);
                    continue;
                }
            }
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.message || `GitHub push error (${path}): ${res.status}`);
            }
            const data = await res.json();
            localStorage.setItem(shaKey, data.content.sha);
            return { payload, merged: payload !== localPayload };
        }
        throw new Error(`GitHub push error (${path}): conflict persisted after merge retry`);
    },

    // Pushes only the shards (and the small meta file) whose content
    // actually changed since the last successful push. Returns any docs
    // that came from a conflict-merge (i.e. another device's edit to a doc
    // in the same shard) so the caller can fold them back into its own
    // in-memory state — otherwise that device wouldn't see the other
    // device's change until its next full pull.
    async pushSharded(docs, securityMeta = null) {
        const settings = await this.getSettings();
        if (!settings) return { mergedDocs: [] };
        const pwd = this._pwd();
        const safeDocs = await this._prepDocsForShards(docs);
        const shards = this._groupByShard(safeDocs);
        const resurrected = (DocStorage && typeof DocStorage._getLocalResurrectedIds === 'function') ? DocStorage._getLocalResurrectedIds() : new Set();
        const deletedIds = (DocStorage && typeof DocStorage._getLocalDeletedIds === 'function') ? DocStorage._getLocalDeletedIds() : new Set();
        resurrected.forEach(id => deletedIds.delete(id));
        const mergedDocs = [];

        for (let i = 0; i < this.SHARD_COUNT; i++) {
            const fp = this._shardFingerprint(shards[i]);
            const fpKey = this.SHARD_FP_PREFIX + i;
            if (fp === localStorage.getItem(fpKey)) continue; // unchanged — zero network calls

            const result = await this._putWithMerge(
                this._shardPath(i), settings, this.SHARD_SHA_PREFIX + i, pwd, shards[i],
                (local, remote) => DocStorage._merge(local, Array.isArray(remote) ? remote : [], deletedIds)
            );
            if (result.merged) mergedDocs.push(...result.payload);
            localStorage.setItem(fpKey, this._shardFingerprint(result.payload));
        }

        const meta = securityMeta || this._getLocalSecurityMeta();
        const metaPayload = {
            cfg: this._sanitizeRemoteConfig(settings),
            rb: meta.recoveryBlob || null,
            hint: meta.passwordHint || null,
            deletedIds: [...deletedIds].sort(),
            activityLog: (typeof ActivityLog !== 'undefined') ? ActivityLog.getAll() : []
        };
        const metaFingerprint = await this._metaFingerprint(metaPayload);
        if (metaFingerprint === localStorage.getItem(this.META_FP_KEY)) {
            if (securityMeta) this._applySecurityMeta(securityMeta);
            this._remoteSharded = true;
            if (DocStorage && DocStorage.clearResurrectedIds) await DocStorage.clearResurrectedIds();
            return { mergedDocs };
        }
        const metaResult = await this._putWithMerge(this.META_PATH, settings, this.META_SHA_KEY, pwd, metaPayload, (local, remote) => {
            const res = (DocStorage && typeof DocStorage._getLocalResurrectedIds === 'function') ? DocStorage._getLocalResurrectedIds() : new Set();
            const combined = new Set([...(local.deletedIds || []), ...(remote.deletedIds || [])]);
            res.forEach(id => combined.delete(id));
            return {
                cfg: this._sanitizeRemoteConfig(local.cfg) || this._sanitizeRemoteConfig(remote.cfg),
                rb: local.rb !== undefined ? local.rb : remote.rb,
                hint: local.hint !== undefined ? local.hint : remote.hint,
                deletedIds: [...combined].sort(),
                activityLog: (typeof ActivityLog !== 'undefined')
                    ? ActivityLog.merge(local.activityLog, remote.activityLog)
                    : (local.activityLog || remote.activityLog || [])
            };
        });
        // A meta conflict means another device pushed activity entries we
        // don't have locally yet — fold the merged result back in now
        // rather than waiting for this device's next pull.
        if (metaResult.merged && typeof ActivityLog !== 'undefined') {
            ActivityLog.mergeIncoming(metaResult.payload.activityLog);
        }
        this._cacheMetaFingerprint(await this._metaFingerprint(metaResult.payload));
        if (securityMeta) this._applySecurityMeta(securityMeta);
        this._remoteSharded = true;
        if (DocStorage && DocStorage.clearResurrectedIds) await DocStorage.clearResurrectedIds();

        return { mergedDocs };
    },

    // Pulls only what actually changed since the last successful pull
    // (checked via one git-tree listing call), reassembling the full doc
    // list from a mix of freshly-fetched shards and the existing local
    // cache for anything unchanged. Returns null if this vault hasn't been
    // migrated to sharded storage yet (no meta file remotely) — callers
    // should fall back to the legacy pull() in that case.
    //
    // Perf note: the original version of this method unconditionally
    // fetched + decrypted the meta file AND all SHARD_COUNT shards on
    // EVERY pull (every app load, every save's post-conflict re-pull),
    // regardless of whether anything had changed remotely. That's 17
    // network round-trips + up to 17 AES-GCM decrypts every time, which
    // measured slower in practice than the single-file legacy pull() it
    // replaced — the opposite of the intended optimization. This version
    // adds one cheap tree-listing call up front and only does real work
    // for files whose sha actually moved.
    async pullSharded() {
        const settings = await this.getSettings();
        if (!settings) return null;
        const pwd = this._pwd();

        const tree = await this._getTree(settings);
        if (!tree) return null; // tree API unreachable — caller falls back to legacy pull()
        const metaSha = tree[this.META_PATH];
        if (!metaSha) return null; // vault not migrated to sharded mode yet
        this._remoteSharded = true;

        let meta;
        if (metaSha === localStorage.getItem(this.META_SHA_KEY)) {
            // Meta hasn't changed since our last pull — everything it
            // carries was already applied to local storage back then.
            meta = {
                cfg: settings,
                rb: localStorage.getItem(LocalAuth.RECOVERY_KEY) || null,
                hint: (window.LocalAuth && LocalAuth.getHint) ? LocalAuth.getHint() : '',
                deletedIds: [...DocStorage._getLocalDeletedIds()],
                activityLog: (typeof ActivityLog !== 'undefined') ? ActivityLog.getAll() : []
            };
        } else {
            const metaFile = await this._getFile(this.META_PATH, settings);
            if (!metaFile) return null;
            localStorage.setItem(this.META_SHA_KEY, metaFile.sha);
            const metaRaw = this._b64decode(metaFile.content);
            meta = await this._decodePayload(metaRaw, pwd);
            this._cacheMetaFingerprint(await this._metaFingerprint(meta));
        }

        // "Unchanged shard" only means "skip re-fetching it" if we actually
        // have trustworthy local content to fall back to. Relying on the
        // shard-sha cache alone is NOT enough — it can be ahead of the
        // actual local doc cache (e.g. a prior _saveLocal() failed on a
        // full localStorage quota, per Sprint 21, after a sync had already
        // cached the new shard shas; or this is the first call after a
        // fresh migration, which pushes shards but never populates
        // DocStorage's local cache itself). When there's no local doc data
        // to fall back on, treat every shard as changed and fetch it for
        // real — falling back to the pre-optimization behavior only in
        // that narrow case, instead of silently returning empty/stale data.
        const localAll = (DocStorage ? await DocStorage._getLocal() : null) || [];
        const hasLocalFallback = localAll.length > 0;

        const changedIndices = [];
        for (let i = 0; i < this.SHARD_COUNT; i++) {
            const remoteSha = tree[this._shardPath(i)];
            if (!remoteSha) continue;
            const unchanged = hasLocalFallback && remoteSha === localStorage.getItem(this.SHARD_SHA_PREFIX + i);
            if (!unchanged) changedIndices.push(i);
        }

        const changedFiles = await Promise.all(changedIndices.map(i => this._getFile(this._shardPath(i), settings)));
        const freshDocsByShard = {};
        for (let k = 0; k < changedIndices.length; k++) {
            const i = changedIndices[k];
            const file = changedFiles[k];
            if (!file) continue;
            localStorage.setItem(this.SHARD_SHA_PREFIX + i, file.sha);
            const raw = this._b64decode(file.content);
            const shardDocs = await this._decodePayload(raw, pwd);
            if (Array.isArray(shardDocs)) {
                freshDocsByShard[i] = shardDocs;
                localStorage.setItem(this.SHARD_FP_PREFIX + i, this._shardFingerprint(shardDocs));
            }
        }

        // Reassemble: freshly-fetched content for shards that changed (or
        // that we had no trustworthy fallback for), the existing local doc
        // cache (grouped the same way) for anything genuinely unchanged.
        const localByShard = this._groupByShard(localAll);
        const allDocs = [];
        for (let i = 0; i < this.SHARD_COUNT; i++) {
            const docs = Object.prototype.hasOwnProperty.call(freshDocsByShard, i) ? freshDocsByShard[i] : localByShard[i];
            allDocs.push(...docs);
        }

        // Fold any activity entries from other devices into this device's
        // local log now — otherwise they'd only ever be visible on the
        // device that recorded them, defeating the point of syncing it.
        if (typeof ActivityLog !== 'undefined') ActivityLog.mergeIncoming(meta.activityLog);

        return {
            docs: allDocs,
            cfg: meta.cfg || null,
            deletedIds: meta.deletedIds || [],
            recoveryBlob: meta.rb || null,
            passwordHint: meta.hint || null
        };
    },

    // True if this vault has already been migrated to sharded storage
    // remotely (meta file exists), independent of whether THIS device has
    // synced it yet. Called on every save (syncPush), so this uses the
    // cheap tree listing rather than fetching the full meta file content
    // just to check it exists.
    async isRemoteSharded() {
        if (this._remoteSharded) return true;
        const settings = await this.getSettings();
        if (!settings) return false;
        const tree = await this._getTree(settings);
        const isSharded = tree
            ? !!tree[this.META_PATH]
            : !!(await this._getFile(this.META_PATH, settings)); // tree API unreachable — fall back
        if (isSharded) this._remoteSharded = true;
        return isSharded;
    },

    // One-time, ADDITIVE migration: reads the existing single-file vault via
    // the legacy pull(), writes it out as SHARD_COUNT shard files + a meta
    // file. Does NOT touch or delete DATA_PATH — the old single file stays
    // exactly as it was, readable as a manual fallback/backup. Idempotent —
    // safe to re-run (unchanged shards are fingerprint-skipped after the
    // first run).
    async migrateToSharded() {
        const legacy = await this.pull();
        if (!legacy) throw new Error('Could not read the existing vault (pull() returned nothing) — nothing to migrate.');
        await this.pushSharded(legacy.docs, {
            recoveryBlob: localStorage.getItem(LocalAuth.RECOVERY_KEY) || null,
            passwordHint: (window.LocalAuth && LocalAuth.isHintSyncEnabled && LocalAuth.isHintSyncEnabled() && LocalAuth.getHint) ? LocalAuth.getHint() : ''
        });
        return { migratedDocCount: legacy.docs.length };
    },

    // Reads back BOTH the legacy single file and the freshly-written shards
    // and byte-compares the reassembled doc sets. Does not mutate anything.
    async verifyShardedMigration() {
        const legacy = await this.pull();
        const sharded = await this.pullSharded();
        if (!legacy || !sharded) return { ok: false, reason: 'missing legacy or sharded data', hasLegacy: !!legacy, hasSharded: !!sharded };
        const norm = arr => [...arr].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map(d => JSON.stringify(d));
        const legacyNorm = norm(legacy.docs);
        const shardedNorm = norm(sharded.docs);
        const mismatches = [];
        const max = Math.max(legacyNorm.length, shardedNorm.length);
        for (let i = 0; i < max; i++) {
            if (legacyNorm[i] !== shardedNorm[i]) mismatches.push({ index: i, legacy: legacyNorm[i], sharded: shardedNorm[i] });
        }
        return {
            ok: mismatches.length === 0 && legacy.docs.length === sharded.docs.length,
            legacyCount: legacy.docs.length,
            shardedCount: sharded.docs.length,
            mismatchCount: mismatches.length,
            mismatches: mismatches.slice(0, 5) // cap — just enough to diagnose, not flood output
        };
    },

    // ========================
    // SYNC DISPATCHER — auto-detect + self-migrate, no manual token/testing needed
    // ========================
    // Always asks the remote which format is authoritative (never trusts a
    // local flag) so every device naturally converges to sharded mode as
    // soon as ANY device has migrated it — no coordination needed, and no
    // device is ever left writing to an abandoned legacy file. This is what
    // DocStorage.getAll()/save() actually call; push()/pull() above stay
    // untouched as the underlying legacy implementation.
    async syncPull() {
        const sharded = await this.pullSharded();
        if (sharded) return sharded;

        // Not sharded remotely yet. Read the legacy file (unchanged current
        // behavior) and, in the background, attempt a one-time migration.
        // Failure here is silent and harmless — this device just keeps
        // working on the legacy path exactly as it does today, and
        // migration is retried on this device's next pull. Deliberately
        // fire-and-forget so this doesn't add latency to the current load.
        const legacy = await this.pull();
        if (legacy) {
            this.migrateToSharded()
                .then(() => this.verifyShardedMigration())
                .then(report => {
                    if (report.ok) console.log('[GitHubSync] Auto-migrated vault to sharded sync.', report);
                    else console.warn('[GitHubSync] Sharded migration verification failed — staying on legacy sync (no data at risk, old file untouched).', report);
                })
                .catch(e => console.warn('[GitHubSync] Sharded migration attempt failed — staying on legacy sync.', e));
        }
        return legacy;
    },

    async syncPush(docs, options = {}) {
        try {
            const isSharded = await this.isRemoteSharded();
            const result = isSharded
                ? await this.pushSharded(docs, options.securityMeta)
                : await this.push(docs, true, options);
            return result;
        } finally {
            // Seal even when the document push fails. A new browser needs the
            // PAT before it can retry the documents themselves.
            await this.publishSealedToken();
        }
    }
};

window.GitHubSync = GitHubSync;

// ========================
// WORKSPACE REGISTRY — which workspaces exist, shared across devices
// ========================
// wsKey()/wsPath() at the top of this file namespace the CONTENTS of a
// workspace. This is the index: which workspace ids exist and what they are
// called. It used to live only in the browser that created them, so a
// workspace created on one device pushed its documents to workspaces/<id>/ in
// the vault repo and then stayed invisible everywhere else — a second device's
// switcher only ever offered workspaces that device had created itself, and
// the synced data had no way in.
//
// The registry travels with the vault now, in ONE global file. Deliberately
// not wsPath()-scoped: it describes every workspace, so it cannot live inside
// any single one of them. Encrypted like the rest of the vault, because
// workspace names are user data and the vault repo is public.
const WorkspaceRegistry = {
    PATH: 'database/workspaces.json',
    // Global too — one file, one sha. Namespacing this per workspace would give
    // each one its own stale sha for the same file and turn every push into a
    // conflict.
    SHA_KEY: 'docvault_workspaces_sha',
    TOMBSTONE_KEY: 'docvault_workspaces_deleted',
    DEFAULT_NAME_KEY: 'docvault_workspace_default_name',
    DEFAULT_NAME_AT_KEY: 'docvault_workspace_default_name_at',
    NAME_MAX: 32,
    // A deletion has to be recorded, not merely applied: any device that still
    // holds the workspace would otherwise re-publish it on its next sync and
    // resurrect it everywhere. Tombstones are kept long enough for every device
    // to have synced at least once.
    TOMBSTONE_TTL: 90 * 24 * 60 * 60 * 1000,

    _list(key) {
        try {
            const stored = JSON.parse(localStorage.getItem(key) || '[]');
            return Array.isArray(stored) ? stored : [];
        } catch (e) { return []; }
    },

    // The registry as it stands on THIS device, in the shape that travels to
    // GitHub. Normalised through merge() so local and remote are always
    // compared like for like.
    readLocal() {
        let defaultName = '';
        let defaultNameAt = 0;
        try {
            defaultName = localStorage.getItem(this.DEFAULT_NAME_KEY) || '';
            defaultNameAt = Number(localStorage.getItem(this.DEFAULT_NAME_AT_KEY)) || 0;
        } catch (e) { /* an unreadable label must not fail the whole sync */ }
        return this.merge({
            workspaces: this._list(WS_REGISTRY_KEY),
            deleted: this._list(this.TOMBSTONE_KEY),
            defaultName,
            defaultNameAt
        }, null);
    },

    // Union of both sides, last-write-wins per workspace. Both sides are
    // untrusted input — an id becomes part of a localStorage key AND a GitHub
    // path, so every one is re-validated here rather than on the way in.
    merge(local, remote) {
        const left = (local && typeof local === 'object') ? local : {};
        const right = (remote && typeof remote === 'object') ? remote : {};
        const now = Date.now();

        const tombstones = new Map();
        [...(left.deleted || []), ...(right.deleted || [])].forEach(entry => {
            if (!entry || typeof entry.id !== 'string' || !WS_ID_PATTERN.test(entry.id) || entry.id === WS_DEFAULT_ID) return;
            const deletedAt = Number(entry.deletedAt) || 0;
            if (now - deletedAt > this.TOMBSTONE_TTL) return;
            if (!(tombstones.get(entry.id) >= deletedAt)) tombstones.set(entry.id, deletedAt);
        });

        const workspaces = new Map();
        [...(left.workspaces || []), ...(right.workspaces || [])].forEach(entry => {
            if (!entry || typeof entry.id !== 'string' || !WS_ID_PATTERN.test(entry.id) || entry.id === WS_DEFAULT_ID) return;
            const createdAt = Number(entry.createdAt) || 0;
            const candidate = {
                id: entry.id,
                name: String(entry.name || entry.id).slice(0, this.NAME_MAX),
                createdAt,
                // Registry entries written before the registry synced carry no
                // updatedAt; their creation time is the only version they have.
                updatedAt: Number(entry.updatedAt) || createdAt
            };
            const seen = workspaces.get(candidate.id);
            if (seen) {
                // Keep the earliest creation date either side knows about; the
                // name is whichever side renamed it last.
                candidate.createdAt = Math.min(seen.createdAt || candidate.createdAt, candidate.createdAt || seen.createdAt);
                if (seen.updatedAt >= candidate.updatedAt) {
                    candidate.name = seen.name;
                    candidate.updatedAt = seen.updatedAt;
                }
            }
            workspaces.set(candidate.id, candidate);
        });

        const leftAt = Number(left.defaultNameAt) || 0;
        const rightAt = Number(right.defaultNameAt) || 0;
        const label = rightAt > leftAt ? right : left;
        return {
            workspaces: [...workspaces.values()]
                // A tombstone wins unless the workspace was renamed or
                // re-created after the deletion was recorded.
                .filter(w => !(tombstones.has(w.id) && tombstones.get(w.id) >= w.updatedAt))
                .sort((a, b) => (a.createdAt - b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
            deleted: [...tombstones.entries()]
                .map(([id, deletedAt]) => ({ id, deletedAt }))
                .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
            defaultName: String(label.defaultName || '').slice(0, this.NAME_MAX),
            defaultNameAt: Math.max(leftAt, rightAt)
        };
    },

    // Removes every localStorage key a workspace owns. Enumerated by prefix
    // rather than by a fixed list because per-document history keys carry a
    // document id, so they cannot be named up front.
    purgeLocalData(id) {
        if (typeof id !== 'string' || !WS_ID_PATTERN.test(id) || id === WS_DEFAULT_ID) return 0;
        const prefix = 'ws_' + id + '__';
        const doomed = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith(prefix)) doomed.push(key);
        }
        doomed.forEach(key => localStorage.removeItem(key));
        return doomed.length;
    },

    // Records a deletion so other devices apply it instead of re-publishing the
    // workspace back at us.
    recordDeletion(id) {
        if (typeof id !== 'string' || !WS_ID_PATTERN.test(id) || id === WS_DEFAULT_ID) return;
        const kept = this._list(this.TOMBSTONE_KEY).filter(entry => !entry || entry.id !== id);
        kept.push({ id, deletedAt: Date.now() });
        try { localStorage.setItem(this.TOMBSTONE_KEY, JSON.stringify(kept)); }
        catch (e) { console.warn('Could not record the workspace deletion for other devices:', e); }
    },

    // Writes a merged registry back to this device. Reports what changed, so a
    // caller can re-render, and whether the workspace the user is currently in
    // was deleted somewhere else.
    writeLocal(payload) {
        const before = JSON.stringify(this.readLocal());
        const activeId = activeWorkspaceId();
        const live = new Set(payload.workspaces.map(w => w.id));

        localStorage.setItem(WS_REGISTRY_KEY, JSON.stringify(payload.workspaces));
        localStorage.setItem(this.TOMBSTONE_KEY, JSON.stringify(payload.deleted));
        if (payload.defaultName) localStorage.setItem(this.DEFAULT_NAME_KEY, payload.defaultName);
        else localStorage.removeItem(this.DEFAULT_NAME_KEY);
        if (payload.defaultNameAt) localStorage.setItem(this.DEFAULT_NAME_AT_KEY, String(payload.defaultNameAt));

        // Documents belonging to a workspace deleted on another device are dead
        // weight here. The one the user is sitting in is left intact — the
        // caller moves them out of it first, so nothing is purged mid-session.
        let activeWasDeleted = false;
        payload.deleted.forEach(({ id }) => {
            if (live.has(id)) return;
            if (id === activeId) { activeWasDeleted = true; return; }
            this.purgeLocalData(id);
        });
        return { changed: JSON.stringify(this.readLocal()) !== before, activeWasDeleted };
    },

    async _fetchRemote(settings, pwd) {
        const file = await GitHubSync._getFile(this.PATH, settings);
        if (!file) {
            // Nothing published yet. A leftover sha would make the first push
            // conflict against a file that does not exist.
            localStorage.removeItem(this.SHA_KEY);
            return null;
        }
        localStorage.setItem(this.SHA_KEY, file.sha);
        try {
            const parsed = await GitHubSync._decodePayload(GitHubSync._b64decode(file.content), pwd);
            return (parsed && typeof parsed === 'object') ? parsed : null;
        } catch (e) {
            // Undecryptable is not the same as unreachable: this is what a
            // master password changed on another device looks like. Treating it
            // as an empty remote republishes the registry under the current
            // password, which repairs it. With no password to re-encrypt under,
            // bail instead — overwriting an encrypted registry with a plaintext
            // one would leak every workspace name into a public repo.
            if (!pwd) throw e;
            console.warn('[workspaces] the shared workspace registry could not be decrypted; republishing it:', e);
            return null;
        }
    },

    // Pull, merge, write back, and publish when this device knows something the
    // repo does not. Never throws: a registry that cannot be reached leaves the
    // device on exactly the workspaces it already had, and the next sync
    // retries.
    async sync() {
        const unchanged = { changed: false, activeWasDeleted: false };
        let settings = null;
        try { settings = await GitHubSync.getSettings(); } catch (e) { settings = null; }
        if (!settings || !settings.token) return unchanged;
        const pwd = sessionStorage.getItem('docvault_pwd') || null;

        let remote;
        try { remote = await this._fetchRemote(settings, pwd); }
        catch (e) {
            console.warn('[workspaces] could not read the shared workspace registry:', e);
            return unchanged;
        }

        const merged = this.merge(this.readLocal(), remote);
        const result = this.writeLocal(merged);

        // Nothing to add — the repo already says everything this device knows.
        if (remote && JSON.stringify(this.merge(remote, null)) === JSON.stringify(merged)) return result;

        try {
            const pushed = await GitHubSync._putWithMerge(
                this.PATH, settings, this.SHA_KEY, pwd, merged,
                (local, incoming) => this.merge(local, incoming)
            );
            if (pushed.merged) {
                const reapplied = this.writeLocal(pushed.payload);
                result.changed = result.changed || reapplied.changed;
                result.activeWasDeleted = result.activeWasDeleted || reapplied.activeWasDeleted;
            }
        } catch (e) {
            // Local state is already correct; only publishing failed.
            console.warn('[workspaces] could not publish the shared workspace registry:', e);
        }
        return result;
    }
};

window.WorkspaceRegistry = WorkspaceRegistry;

// ========================
// DOC STORAGE
// ========================
const DocStorage = {
    // Workspace-scoped — see wsKey() at the top of this file.
    get STORAGE_KEY() { return wsKey('docvault_docs'); },
    get DELETED_IDS_KEY() { return wsKey('docvault_deleted_ids'); },
    get RESURRECTED_IDS_KEY() { return wsKey('docvault_resurrected_ids'); },
    get PENDING_SYNC_KEY() { return wsKey('docvault_sync_pending'); },
    get MAX_BUG_NUMBER_KEY() { return wsKey('docvault_max_bug_number'); },

    _pwd() {
        return sessionStorage.getItem('docvault_pwd') || null;
    },

    async _encryptCredPasswords(docs, pwd) {
        if (!pwd || !Array.isArray(docs)) return docs;
        return Promise.all(docs.map(async doc => {
            if (doc.category !== 'credential' || !doc.password) return doc;
            if (Vault.isEncrypted(doc.password)) {
                if (Vault.getVersion(doc.password) === 2) return doc;
                const migrated = await Vault.migrate(doc.password, pwd);
                return { ...doc, password: migrated.ciphertext };
            }
            const encPwd = await Vault.encrypt(doc.password, pwd);
            return { ...doc, password: encPwd };
        }));
    },

    async _decryptCredPasswords(docs, pwd) {
        if (!Array.isArray(docs)) return docs;
        return Promise.all(docs.map(async doc => {
            if (doc.category !== 'credential' || !doc.password || !Vault.isEncrypted(doc.password)) return doc;
            if (!pwd) return { ...doc, password: '' };
            try {
                const plain = await Vault.decrypt(doc.password, pwd);
                return { ...doc, password: typeof plain === 'string' ? plain : '' };
            } catch(e) { return { ...doc, password: '' }; }
        }));
    },

    _getLocalDeletedIds() {
        try {
            return new Set(JSON.parse(localStorage.getItem(this.DELETED_IDS_KEY) || '[]'));
        } catch(e) { return new Set(); }
    },

    _saveLocalDeletedIds(set) {
        localStorage.setItem(this.DELETED_IDS_KEY, JSON.stringify([...set]));
    },

    _getLocalResurrectedIds() {
        try {
            return new Set(JSON.parse(localStorage.getItem(this.RESURRECTED_IDS_KEY) || '[]'));
        } catch(e) { return new Set(); }
    },

    _saveLocalResurrectedIds(set) {
        localStorage.setItem(this.RESURRECTED_IDS_KEY, JSON.stringify([...set]));
    },

    async addResurrectedIds(ids) {
        if (!ids || !ids.length) return;
        const set = this._getLocalResurrectedIds();
        ids.forEach(id => set.add(id));
        this._saveLocalResurrectedIds(set);
    },

    async clearResurrectedIds() {
        try { localStorage.removeItem(this.RESURRECTED_IDS_KEY); } catch(e) {}
    },

    async removeDeletedIds(ids) {
        if (!ids || !ids.length) return;
        const set = this._getLocalDeletedIds();
        ids.forEach(id => set.delete(id));
        this._saveLocalDeletedIds(set);
    },

    async addDeletedIds(ids) {
        if (!ids || !ids.length) return;
        const set = this._getLocalDeletedIds();
        ids.forEach(id => set.add(id));
        this._saveLocalDeletedIds(set);
        const res = this._getLocalResurrectedIds();
        if (res.size > 0) {
            let changed = false;
            ids.forEach(id => { if (res.delete(id)) changed = true; });
            if (changed) this._saveLocalResurrectedIds(res);
        }
    },

    _reconstructBugStatusChain(events) {
        if (!Array.isArray(events) || !events.length) return [];
        const map = new Map();
        for (const ev of events) {
            if (!ev || typeof ev !== 'object') continue;
            const key = `${ev.type || 'status_changed'}|${ev.from == null ? 'null' : ev.from}|${ev.to || ''}|${Number(ev.ts) || 0}`;
            const cur = map.get(key);
            if (!cur || (cur.estimated && !ev.estimated)) map.set(key, ev);
        }
        const sorted = Array.from(map.values()).sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
        const chain = [];
        let curr = null;
        for (const ev of sorted) {
            const to = String(ev.to || '');
            if (!to) continue;
            const from = curr === null ? (ev.from == null ? null : String(ev.from)) : curr;
            if (from !== null && from === to) continue;
            chain.push({ type: 'status_changed', from, to, ts: Number(ev.ts) || 0, ...(ev.estimated ? { estimated: true } : {}) });
            curr = to;
        }
        return chain;
    },

    _mergeDocHistories(w, l) {
        if (!w || !l) return w;
        const out = { ...w };
        const we = Array.isArray(w.bugStatusEvents) ? w.bugStatusEvents : [];
        const le = Array.isArray(l.bugStatusEvents) ? l.bugStatusEvents : [];
        if (we.length || le.length) {
            const chain = this._reconstructBugStatusChain([...we, ...le]);
            if (chain.length) {
                out.bugStatusEvents = chain;
                if (chain[chain.length - 1]?.to) out.bugStatus = chain[chain.length - 1].to;
            }
        }
        const wr = Array.isArray(w.bugData?.resolutionHistory) ? w.bugData.resolutionHistory : [];
        const lr = Array.isArray(l.bugData?.resolutionHistory) ? l.bugData.resolutionHistory : [];
        if (wr.length || lr.length) {
            const rMap = new Map();
            for (const item of [...wr, ...lr]) {
                if (!item || typeof item !== 'object') continue;
                const k = `${item.resolution || ''}|${item.duplicateOf || ''}|${Number(item.clearedAt) || 0}`;
                if (!rMap.has(k)) rMap.set(k, item);
            }
            out.bugData = { ...(out.bugData || {}), resolutionHistory: Array.from(rMap.values()).sort((a, b) => (Number(a.clearedAt) || 0) - (Number(b.clearedAt) || 0)) };
        }
        return out;
    },

    _getMaxBugNumber() {
        try {
            const n = Number(localStorage.getItem(this.MAX_BUG_NUMBER_KEY));
            return Number.isFinite(n) && n > 0 ? n : 0;
        } catch(e) { return 0; }
    },

    _saveMaxBugNumber(n) {
        try {
            const next = Math.max(this._getMaxBugNumber(), Number(n) || 0);
            localStorage.setItem(this.MAX_BUG_NUMBER_KEY, String(next));
            return next;
        } catch(e) { return Number(n) || 0; }
    },

    allocateBugNumber(currentDocMax = 0) {
        const next = Math.max(this._getMaxBugNumber(), Number(currentDocMax) || 0) + 1;
        this._saveMaxBugNumber(next);
        return next;
    },

    deconflictBugNumbers(docs) {
        if (!Array.isArray(docs) || !docs.length) return false;
        let max = this._getMaxBugNumber();
        const bugs = [];
        for (const d of docs) {
            if (d && d.category === 'bug') {
                bugs.push(d);
                if (typeof d.bugNumber === 'number' && d.bugNumber > max) max = d.bugNumber;
            }
        }
        if (!bugs.length) return false;
        const assigned = bugs.filter(b => typeof b.bugNumber === 'number' && b.bugNumber > 0);
        const unassigned = bugs.filter(b => typeof b.bugNumber !== 'number' || b.bugNumber <= 0);
        assigned.sort((a, b) => (a.bugNumber - b.bugNumber) || ((Number(a.createdAt) || 0) - (Number(b.createdAt) || 0)) || String(a.id || '').localeCompare(String(b.id || '')));
        unassigned.sort((a, b) => ((Number(a.createdAt) || 0) - (Number(b.createdAt) || 0)) || String(a.id || '').localeCompare(String(b.id || '')));
        let changed = false;
        const seen = new Set();
        for (const b of assigned) {
            if (!seen.has(b.bugNumber)) {
                seen.add(b.bugNumber);
            } else {
                b.bugNumber = ++max;
                seen.add(b.bugNumber);
                changed = true;
            }
        }
        for (const b of unassigned) {
            b.bugNumber = ++max;
            seen.add(b.bugNumber);
            changed = true;
        }
        this._saveMaxBugNumber(max);
        return changed;
    },

    cleanOrphanedDocReferences(docs, deletedIds = new Set(), existingIds = null) {
        if (!Array.isArray(docs)) return false;
        const del = (deletedIds instanceof Set) ? deletedIds : new Set(deletedIds || []);
        const isOrphan = id => !id || del.has(id) || (existingIds && !existingIds.has(id));
        let changed = false;
        const cleanArr = (obj, key) => {
            if (!obj || !Array.isArray(obj[key])) return;
            const next = obj[key].filter(id => !isOrphan(id));
            if (next.length !== obj[key].length) { obj[key] = next; changed = true; }
        };
        for (const d of docs) {
            if (!d || typeof d !== 'object') continue;
            if (d.category === 'testrun' && d.runData) {
                cleanArr(d.runData, 'targetIds');
                for (const k of ['snapshot', 'metaSnapshot', 'results']) {
                    if (d.runData[k]) {
                        for (const id of Object.keys(d.runData[k])) {
                            if (isOrphan(id)) { delete d.runData[k][id]; changed = true; }
                        }
                    }
                }
            } else if (d.category === 'testplan' && d.tcPlanData) {
                cleanArr(d.tcPlanData, 'linkedTCs');
                cleanArr(d.tcPlanData, 'linkedRuns');
            } else if (d.category === 'release' && d.releaseData) {
                cleanArr(d.releaseData, 'linkedRuns');
                cleanArr(d.releaseData, 'linkedBugs');
                cleanArr(d.releaseData, 'linkedEnvs');
            } else if (d.category === 'environment' && d.envData) {
                cleanArr(d.envData, 'linkedCreds');
            } else if (d.category === 'apitest' && d.apiTcData && d.apiTcData.linkedApiId && isOrphan(d.apiTcData.linkedApiId)) {
                d.apiTcData.linkedApiId = '';
                changed = true;
            } else if (d.category === 'bug' && d.bugData) {
                if (d.bugData.linkedTc && isOrphan(d.bugData.linkedTc)) { d.bugData.linkedTc = ''; changed = true; }
                if (d.bugData.foundInTc && isOrphan(d.bugData.foundInTc)) { delete d.bugData.foundInTc; changed = true; }
                if (d.bugData.foundInRun && isOrphan(d.bugData.foundInRun)) { delete d.bugData.foundInRun; changed = true; }
                if (d.bugData.duplicateOf && isOrphan(d.bugData.duplicateOf)) {
                    d.bugData.duplicateOf = '';
                    if (d.bugData.resolution === 'duplicate') { d.bugData.resolution = ''; d.bugData.triagedAt = null; }
                    changed = true;
                }
            }
        }
        return changed;
    },

    _merge(local, remote, deletedIds = new Set()) {
        const map = new Map();
        (local || []).forEach(d => { if (!deletedIds.has(d.id)) map.set(d.id, d); });
        (remote || []).forEach(r => {
            if (deletedIds.has(r.id)) return;
            const l = map.get(r.id);
            const remoteVersion = Math.max(Number(r.updatedAt) || 0, Number(r.focusWorkflowUpdatedAt) || 0);
            const localVersion = Math.max(Number(l?.updatedAt) || 0, Number(l?.focusWorkflowUpdatedAt) || 0);
            if (!l || remoteVersion > localVersion) map.set(r.id, r);
            if (l) {
                const winner = map.get(r.id);
                const loser = (winner === r) ? l : r;
                map.set(r.id, this._mergeDocHistories(winner, loser));
            }
        });
        const merged = Array.from(map.values());
        this.deconflictBugNumbers(merged);
        this.cleanOrphanedDocReferences(merged, deletedIds);
        return merged;
    },

    async _getLocal() {
        const key = this.STORAGE_KEY;
        let raw;
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            raw = await new Promise(resolve =>
                chrome.storage.local.get(key, result => resolve(result[key] || null))
            );
            if (raw && typeof raw !== 'string') return raw;
        } else {
            raw = localStorage.getItem(key);
        }
        if (!raw) return null;
        try {
            let parsed;
            let sourceVersion = 0;
            const pwd = this._pwd();
            if (Vault.isEncrypted(raw)) {
                if (!pwd) return null;
                sourceVersion = Vault.getVersion(raw);
                parsed = await Vault.decrypt(raw, pwd);
            } else {
                parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            }
            const decryptedDocs = await this._decryptCredPasswords(parsed, pwd);
            if ((sourceVersion === 1 || (!Vault.isEncrypted(raw) && raw)) && pwd) {
                try {
                    const safeDocs = await this._encryptCredPasswords(decryptedDocs, pwd);
                    const upgraded = await Vault.encryptVerified(safeDocs, pwd);
                    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                        await new Promise(resolve => chrome.storage.local.set({ [key]: upgraded }, resolve));
                    } else {
                        localStorage.setItem(key, upgraded);
                    }
                } catch (migrationError) {
                    console.warn('Local documents remain unencrypted or on Vault V1; migration will retry.', migrationError);
                }
            }
            return decryptedDocs;
        } catch(e) { return null; }
    },

    async _saveLocal(docs) {
        const key = this.STORAGE_KEY;
        const pwd = this._pwd();
        let toStore;
        try {
            const docsToStore = await this._encryptCredPasswords(docs, pwd);
            toStore = pwd ? await Vault.encrypt(docsToStore, pwd) : JSON.stringify(docsToStore);
        } catch(e) {
            console.error('Error encrypting docs locally:', e);
            if (typeof toast === 'function') {
                toast('Could not encrypt your changes; the existing vault was left untouched.', 'error');
            }
            return false;
        }
        try {
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                await new Promise(resolve => chrome.storage.local.set({ [key]: toStore }, resolve));
            } else {
                localStorage.setItem(key, toStore);
            }
            return true;
        } catch(e) {
            // Previously this only logged to console — a user who exceeded the
            // browser's ~5-10MB per-origin localStorage quota (plausible with
            // embedded images/attachments in a large vault) would have their
            // edit silently vanish on the next reload with zero warning
            // (Sprint 21 optimization audit). Now it surfaces clearly instead.
            console.error('Error saving docs locally:', e);
            const isQuotaError = e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014;
            if (typeof toast === 'function') {
                toast(isQuotaError
                    ? 'Could not save — local storage is full. Free up space (delete old documents/images) or your changes will be lost on reload.'
                    : 'Could not save your changes locally: ' + e.message, 'error');
            }
            return false;
        }
    },

    async getAll() {
        const local = await this._getLocal();
        const resurrected = this._getLocalResurrectedIds();
        const localDeletedIds = this._getLocalDeletedIds();
        if (resurrected.size > 0) {
            let purged = false;
            resurrected.forEach(id => {
                if (localDeletedIds.delete(id)) purged = true;
            });
            if (purged) this._saveLocalDeletedIds(localDeletedIds);
        }

        if (!(await GitHubSync.isConfigured())) return local;

        const remote = await GitHubSync.syncPull();
        if (!remote) return local;

        const { docs: remoteDocs, deletedIds: remoteDeletedIds } = remote;
        const allDeletedIds = new Set(
            [...localDeletedIds, ...(remoteDeletedIds || [])].filter(id => !resurrected.has(id))
        );
        if (allDeletedIds.size > localDeletedIds.size) {
            this._saveLocalDeletedIds(allDeletedIds);
        }

        const merged = this._merge(local || [], remoteDocs, allDeletedIds);
        if (JSON.stringify(merged) !== JSON.stringify(local)) {
            await this._saveLocal(merged);
        }
        return merged;
    },

    // Keep retry intent across reloads. The in-memory flag remains for backwards
    // compatibility, while the durable marker makes reconnect recovery reliable
    // after the tab or browser has been restarted.
    _pending: false,
    _syncInFlight: null,
    _queuedSyncDocs: null,

    hasPendingSync() {
        if (this._pending) return true;
        try { return localStorage.getItem(this.PENDING_SYNC_KEY) === '1'; }
        catch (e) { return false; }
    },

    setPendingSync(pending) {
        this._pending = !!pending;
        try {
            if (this._pending) localStorage.setItem(this.PENDING_SYNC_KEY, '1');
            else localStorage.removeItem(this.PENDING_SYNC_KEY);
        } catch (e) {
            // A full/disabled localStorage must not hide the current-session state.
            console.warn('Could not persist sync retry state:', e);
        }
        if (typeof window.updateSyncIndicator === 'function') window.updateSyncIndicator();
    },

    async _applySyncResult(result) {
        // A sharded conflict may merge another device's newer edit into the
        // pushed shard. Fold it into this tab immediately instead of waiting
        // for the next full pull.
        if (!result || !Array.isArray(result.mergedDocs) || result.mergedDocs.length === 0 || typeof documents === 'undefined' || !Array.isArray(documents)) return;
        const byId = new Map(documents.map(d => [d.id, d]));
        result.mergedDocs.forEach(d => {
            const existing = byId.get(d.id);
            const incomingVersion = Math.max(Number(d.updatedAt) || 0, Number(d.focusWorkflowUpdatedAt) || 0);
            const existingVersion = Math.max(Number(existing?.updatedAt) || 0, Number(existing?.focusWorkflowUpdatedAt) || 0);
            if (!existing || incomingVersion > existingVersion) byId.set(d.id, d);
        });
        documents = [...byId.values()];
        this.deconflictBugNumbers(documents);
        // These come straight off a remote shard, bypassing hydrate() — a
        // document written by hand or by an older client can arrive with no tags
        // array, which the list renderer and editor read unguarded.
        if (typeof normalizeDocTags === 'function') normalizeDocTags(documents);
        await this._saveLocal(documents);
        if (typeof render === 'function') render();
    },

    queueSync(docs, options = {}, feedback = {}) {
        // Keep at most the running snapshot and the newest queued snapshot.
        // Rapid edits cannot create overlapping GitHub writes, while obsolete
        // intermediate states are safely superseded by the latest state.
        this._queuedSyncDocs = { docs, options, feedback };
        if (this._syncInFlight) return this._syncInFlight;

        let flight;
        flight = (async () => {
            try {
                while (this._queuedSyncDocs) {
                    const next = this._queuedSyncDocs;
                    this._queuedSyncDocs = null;
                    try {
                        const result = await GitHubSync.syncPush(next.docs, next.options);
                        this.setPendingSync(false);
                        await this._applySyncResult(result);
                    } catch (e) {
                        // Preserve one durable retry intent but drop the queued
                        // burst. Reconnect will send the latest in-memory state.
                        this._queuedSyncDocs = null;
                        this.setPendingSync(true);
                        if (!next.feedback.silent && typeof toast === 'function') {
                            const msg = next.feedback.failurePrefix || (typeof t === 'function' ? t('ghSyncFail') : 'GitHub sync failed');
                            toast(msg + ': ' + e.message, 'error');
                        }
                        return false;
                    }
                }
                return true;
            } finally {
                // Clear the flight before its promise settles. This closes the
                // microtask boundary where a new save could otherwise attach
                // itself to an already-finished drain and remain unprocessed.
                if (this._syncInFlight === flight) this._syncInFlight = null;
            }
        })();
        this._syncInFlight = flight;
        return flight;
    },

    async save(docs) {
        const savedLocally = await this._saveLocal(docs);
        if (await GitHubSync.isConfigured()) this.queueSync(docs);
        return savedLocally;
    },

    async exportData() {
        const docs = await this.getAll();
        if (!docs || docs.length === 0) throw new Error('No data to export.');
        const exportObj = {
            version: '1.0.0',
            exportedAt: new Date().toISOString(),
            documentCount: docs.length,
            documents: docs
        };
        const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `docvault-backup-${new Date().toISOString().split('T')[0]}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    },

    async importData(file, mode = 'merge') {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = async (e) => {
                try {
                    const parsed = JSON.parse(e.target.result);
                    let importDocs = Array.isArray(parsed) ? parsed : (parsed.documents || null);
                    if (!importDocs || !importDocs.every(d => d.id && d.title && d.category)) {
                        return reject(new Error('Invalid document data.'));
                    }
                    const now = Date.now();
                    const importedIds = [];
                    importDocs = importDocs.map(d => {
                        importedIds.push(d.id);
                        const doc = { ...d };
                        if (doc.status === 'deleted') {
                            doc.status = 'draft';
                            delete doc.deletedAt;
                        }
                        doc.updatedAt = Math.max(Number(doc.updatedAt) || 0, now);
                        return doc;
                    });

                    await this.removeDeletedIds(importedIds);
                    await this.addResurrectedIds(importedIds);

                    if (mode === 'replace') {
                        const existing = (await this._getLocal()) || [];
                        const importIdSet = new Set(importedIds);
                        const droppedIds = existing.map(d => d.id).filter(id => !importIdSet.has(id));
                        if (droppedIds.length > 0) {
                            await this.addDeletedIds(droppedIds);
                        }
                        this.deconflictBugNumbers(importDocs);
                        await this.save(importDocs);
                        resolve({ imported: importDocs.length, total: importDocs.length });
                    } else {
                        const existing = (await this.getAll()) || [];
                        const existingMap = new Map(existing.map(d => [d.id, d]));
                        let imported = 0;
                        for (const doc of importDocs) {
                            if (!existingMap.has(doc.id)) {
                                existing.push(doc);
                                imported++;
                            } else if (existingMap.get(doc.id).status === 'deleted') {
                                const idx = existing.findIndex(d => d.id === doc.id);
                                if (idx !== -1) existing[idx] = doc;
                                imported++;
                            }
                        }
                        this.deconflictBugNumbers(existing);
                        await this.save(existing);
                        resolve({ imported, total: existing.length });
                    }
                } catch(err) { reject(new Error('File read error: ' + err.message)); }
            };
            reader.onerror = () => reject(new Error('Cannot read file.'));
            reader.readAsText(file);
        });
    },

    async getSettings() {
        const data = localStorage.getItem(wsKey('docvault_settings'));
        try { return data ? JSON.parse(data) : {}; } catch(e) { return {}; }
    },

    async saveSettings(settings) {
        localStorage.setItem(wsKey('docvault_settings'), JSON.stringify(settings));
    },

    async getUsage() { return { used: 0, total: 0 }; }
};

window.DocStorage = DocStorage;

// ========================
// LOCAL AUTH (Master Password)
// ========================
const LocalAuth = {
    HASH_KEY: 'docvault_master_hash',
    SESSION_KEY: 'docvault_unlocked',
    SESSION_PWD: 'docvault_pwd',
    RECOVERY_KEY: 'docvault_recovery_blob',
    HINT_KEY: 'docvault_pwd_hint',

    async _hash(password) {
        const enc = new TextEncoder().encode(password);
        const buf = await crypto.subtle.digest('SHA-256', enc);
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    },

    async _createVerifier(password) {
        return Vault.encryptVerified({ type: 'docvault-auth', version: 2 }, password);
    },

    async verifyPassword(password, stored = localStorage.getItem(this.HASH_KEY)) {
        if (!stored) return false;
        if (Vault.isEncrypted(stored)) {
            try {
                const marker = await Vault.decrypt(stored, password);
                return marker?.type === 'docvault-auth' && marker?.version === 2;
            } catch { return false; }
        }
        // Legacy installations stored a fast, unsalted SHA-256 verifier. Read it
        // once for compatibility; unlock() replaces it with the V2 verifier.
        return (await this._hash(password)) === stored;
    },

    isConfigured() {
        return !!localStorage.getItem(this.HASH_KEY);
    },

    isUnlocked() {
        return sessionStorage.getItem(this.SESSION_KEY) === '1';
    },

    MIN_PASSWORD_LENGTH: 8,
    // Marks a hash that was just created this session for a first-time/new device.
    // startApp() clears it once sync confirms the password, or rolls the hash back
    // if the password turns out to be wrong for existing remote data (US-401).
    PROVISIONAL_KEY: 'docvault_provisional',

    // Attempts to repair a stale local HASH_KEY by verifying the typed password
    // against the public GitHub vault. Reuses GitHubSync.bootstrap(), which pulls
    // the vault unauthenticated, decrypts it with the given password (via the
    // session password set below), and — on success — re-saves both the GitHub
    // settings and the document cache locally, re-encrypted under this password.
    // Returns true only if the remote vault genuinely decrypted with `password`.
    async _recoverStaleHash(password) {
        if (typeof GitHubSync === 'undefined') return false;
        if (typeof GUEST_MODE !== 'undefined' && GUEST_MODE) return false;
        const prevPwd = sessionStorage.getItem(this.SESSION_PWD);
        sessionStorage.setItem(this.SESSION_PWD, password);
        try {
            const d = GitHubSync.DEFAULTS;
            const ok = await GitHubSync.bootstrap(d.owner, d.repo, d.branch);
            if (!ok) return false;
            localStorage.setItem(this.HASH_KEY, await this._createVerifier(password));
            return true;
        } catch(e) {
            console.error(e);
            return false;
        } finally {
            // unlock() re-sets SESSION_PWD itself right after this returns, but
            // clean up here too in case a caller checks it before that happens.
            if (prevPwd) sessionStorage.setItem(this.SESSION_PWD, prevPwd);
            else sessionStorage.removeItem(this.SESSION_PWD);
        }
    },

    async unlock(password) {
        const btn = document.getElementById('lock-submit-btn');
        if (btn) btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Checking…';
        try {
            const stored = localStorage.getItem(this.HASH_KEY);

            if (!stored) {
                // First-time setup: enforce a minimum password length. (Existing
                // vaults are compared against the stored hash and never re-checked,
                // so no one gets locked out by tightening the policy.)
                if ((password || '').length < this.MIN_PASSWORD_LENGTH) {
                    if (btn) btn.innerHTML = 'Unlock Vault';
                    if (typeof toast === 'function') toast(`Master password must be at least ${this.MIN_PASSWORD_LENGTH} characters.`, 'error');
                    return;
                }
                localStorage.setItem(this.HASH_KEY, await this._createVerifier(password));
                sessionStorage.setItem(this.PROVISIONAL_KEY, '1');
            } else if (!(await this.verifyPassword(password, stored))) {
                // The local hash can go stale when the master password is changed on
                // a different device (changePassword() only updates the device it
                // runs on — HASH_KEY is never synced). Before rejecting, check
                // whether the typed password decrypts the public vault on GitHub; if
                // it does, it's the legitimate new password and this device just
                // hasn't caught up yet. Re-run the same bootstrap this app uses for a
                // brand-new device to repair the stale local hash/settings/doc cache,
                // instead of forcing a localStorage wipe to recover.
                const recovered = await this._recoverStaleHash(password);
                if (!recovered) {
                    if (btn) btn.innerHTML = 'Unlock Vault';
                    if (typeof toast === 'function') toast(typeof t === 'function' ? t('mpIncorrect') : 'Incorrect password.', 'error');
                    return;
                }
                if (typeof toast === 'function') toast('Master password was changed on another device — this device is now in sync.', 'success');
            } else if (!Vault.isEncrypted(stored)) {
                try {
                    localStorage.setItem(this.HASH_KEY, await this._createVerifier(password));
                } catch (migrationError) {
                    console.warn('Legacy password verifier migration will retry.', migrationError);
                }
            }

            sessionStorage.setItem(this.SESSION_PWD, password);
            sessionStorage.setItem(this.SESSION_KEY, '1');

            // Upgrade unencrypted GitHub settings and workspace docs to Vault V2
            try {
                if (typeof GitHubSync !== 'undefined' && GitHubSync.getSettings) {
                    await GitHubSync.getSettings();
                }
                if (typeof workspaceIds === 'function' && typeof wsKeyFor === 'function') {
                    for (const workspaceId of workspaceIds()) {
                        const docsKey = wsKeyFor(workspaceId, 'docvault_docs');
                        const rawDocs = localStorage.getItem(docsKey);
                        if (rawDocs && !Vault.isEncrypted(rawDocs)) {
                            try {
                                const parsed = JSON.parse(rawDocs);
                                const safeDocs = DocStorage ? await DocStorage._encryptCredPasswords(parsed, password) : parsed;
                                const enc = await Vault.encryptVerified(safeDocs, password);
                                localStorage.setItem(docsKey, enc);
                            } catch (migErr) {
                                console.warn('Could not auto-encrypt workspace docs:', migErr);
                            }
                        }
                    }
                }
            } catch (secErr) {
                console.warn('Post-unlock auto-encryption warning:', secErr);
            }
            document.getElementById('lock-screen').classList.add('hidden');
            if (window.resetLockFormState) window.resetLockFormState();
            if (typeof toast === 'function') toast(typeof t === 'function' ? t('vaultUnlocked') : 'Vault Unlocked', 'success');
            if (window._afterUnlock) window._afterUnlock();
        } catch(e) {
            console.error(e);
            if (btn) btn.innerHTML = 'Unlock Vault';
        }
    },

    async changePassword(oldPassword, newPassword) {
        const stored = localStorage.getItem(this.HASH_KEY);
        if (stored && !(await this.verifyPassword(oldPassword, stored))) throw new Error('Current password is incorrect.');

        // One master password unlocks every workspace, so a password change has
        // to re-encrypt EVERY workspace's local document cache — not just the
        // active one, which would leave the others permanently undecryptable.
        const replacements = [];
        for (const workspaceId of workspaceIds()) {
            const docsKey = wsKeyFor(workspaceId, 'docvault_docs');
            const rawDocs = localStorage.getItem(docsKey);
            if (!rawDocs) continue;
            const decryptedDocs = Vault.isEncrypted(rawDocs)
                ? await Vault.decrypt(rawDocs, oldPassword)
                : JSON.parse(rawDocs);
            const plainDocs = await DocStorage._decryptCredPasswords(decryptedDocs, oldPassword);
            const safeDocs = await DocStorage._encryptCredPasswords(plainDocs, newPassword);
            replacements.push({
                key: docsKey,
                previous: rawDocs,
                next: await Vault.encryptVerified(safeDocs, newPassword)
            });
        }

        const rawGh = localStorage.getItem(GitHubSync.SETTINGS_KEY);
        if (rawGh) {
            const settings = Vault.isEncrypted(rawGh)
                ? await Vault.decrypt(rawGh, oldPassword)
                : JSON.parse(rawGh);
            replacements.push({
                key: GitHubSync.SETTINGS_KEY,
                previous: rawGh,
                next: await Vault.encryptVerified(settings, newPassword)
            });
        }

        const nextHash = await this._createVerifier(newPassword);
        const previousSessionPassword = sessionStorage.getItem(this.SESSION_PWD);
        const applied = [];
        try {
            for (const replacement of replacements) {
                localStorage.setItem(replacement.key, replacement.next);
                applied.push(replacement);
            }
            localStorage.setItem(this.HASH_KEY, nextHash);
            sessionStorage.setItem(this.SESSION_PWD, newPassword);
        } catch (error) {
            for (const replacement of applied.reverse()) {
                try { localStorage.setItem(replacement.key, replacement.previous); }
                catch (rollbackError) { console.error('Vault password rollback failed:', rollbackError); }
            }
            try {
                if (stored) localStorage.setItem(this.HASH_KEY, stored);
                else localStorage.removeItem(this.HASH_KEY);
                if (previousSessionPassword) sessionStorage.setItem(this.SESSION_PWD, previousSessionPassword);
                else sessionStorage.removeItem(this.SESSION_PWD);
            } catch (rollbackError) {
                console.error('Vault password metadata rollback failed:', rollbackError);
            }
            Vault.clearKeyCache();
            throw error;
        }
        Vault.clearKeyCache();

        // The recovery blob encrypts the OLD password (keyed by the recovery code,
        // which we don't have here), so it cannot be re-wrapped for the new password
        // and would silently unlock into an undecryptable vault. Revoke it — the user
        // must generate a fresh recovery key. Removing it here also makes the next
        // push send rb:null, clearing the stale blob from GitHub.
        localStorage.removeItem(this.RECOVERY_KEY);
    },

    async generateRecovery(password) {
        const bytes = crypto.getRandomValues(new Uint8Array(20));
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        let raw = '';
        for (let i = 0; i < 20; i++) raw += chars[bytes[i] % 32];
        const code = [raw.slice(0,5), raw.slice(5,10), raw.slice(10,15), raw.slice(15,20)].join('-');
        const blob = await Vault.encrypt({ pwd: password }, raw);
        localStorage.setItem(this.RECOVERY_KEY, blob);
        return code;
    },

    async recoverWithCode(code) {
        const blob = localStorage.getItem(this.RECOVERY_KEY);
        if (!blob) throw new Error('No recovery key found. Generate one in Settings first.');
        const clean = code.replace(/-/g, '').toUpperCase().trim();
        if (clean.length !== 20) throw new Error('Invalid code format — should be 20 characters (dashes optional).');
        try {
            const result = await Vault.decrypt(blob, clean);
            if (Vault.getVersion(blob) === 1) {
                try {
                    const upgraded = await Vault.encryptVerified(result, clean);
                    localStorage.setItem(this.RECOVERY_KEY, upgraded);
                } catch (migrationError) {
                    console.warn('Recovery blob remains on Vault V1; migration will retry.', migrationError);
                }
            }
            return (result && typeof result === 'object' && result.pwd) ? result.pwd : result;
        } catch {
            throw new Error('Incorrect recovery code.');
        }
    },

    getHint() {
        return localStorage.getItem(this.HINT_KEY) || '';
    },

    setHint(text) {
        const value = String(text || '').trim().slice(0, 80);
        if (value) localStorage.setItem(this.HINT_KEY, value);
        else localStorage.removeItem(this.HINT_KEY);
    },

    // Whether the password hint may be synced to the (public) GitHub repo.
    // Opt-in only: the hint is readable by anyone without the master password, so
    // it stays on this device unless the user explicitly enables cross-device sync.
    HINT_SYNC_KEY: 'docvault_hint_sync',
    isHintSyncEnabled() {
        return localStorage.getItem(this.HINT_SYNC_KEY) === '1';
    },
    setHintSync(enabled) {
        if (enabled) localStorage.setItem(this.HINT_SYNC_KEY, '1');
        else localStorage.removeItem(this.HINT_SYNC_KEY);
    },

    reset() {
        if (confirm('Remove Master Password? All encrypted local data will be cleared. Are you sure?')) {
            localStorage.removeItem(this.HASH_KEY);
            localStorage.removeItem(this.RECOVERY_KEY);
            localStorage.removeItem(this.HINT_KEY);
            // Every workspace is encrypted under this one password, so clearing
            // only the active one would leave undecryptable data behind.
            workspaceIds().forEach(id => {
                localStorage.removeItem(wsKeyFor(id, 'docvault_docs'));
                localStorage.removeItem(wsKeyFor(id, 'docvault_max_bug_number'));
            });
            localStorage.removeItem(GitHubSync.SETTINGS_KEY);
            localStorage.removeItem(Vault.SALT_KEY);
            sessionStorage.removeItem(this.SESSION_KEY);
            sessionStorage.removeItem(this.SESSION_PWD);
            Vault.clearKeyCache();
            window.location.reload();
        }
    }
};

window.LocalAuth = LocalAuth;
