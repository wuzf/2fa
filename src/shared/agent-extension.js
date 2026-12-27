/**
 * Deterministic public identity for the local unattended Agent browser extension build.
 * Contains ONLY the public RSA-2048 SubjectPublicKeyInfo (DER base64) used by Chromium
 * manifest `key` to derive a stable extension ID; no private key exists in the repository.
 */
export const AGENT_EXTENSION_MANIFEST_KEY =
	'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA4pomozFggWG8k7xKh3KBWWeDrroc2GUDWgRM+kEAC5as1R0g2T4q2/hM3MRnYkdUogovRkgfpDoMCtB4J2izppfFWTRMsj4+5/seYNn6AEnaUaE8yOOAgCzE6JDXUt0KQ3xjESesmVv8oVIihbHmYtMMFhkjSTvXRehQ1FbtfbNddl6v7jeJYldxWQUVMfsIaOFp8NepDoMxN/gPozaDTvzKvOOZL9LfUTVj56aEJ6Wqgtu3EPJ9k5zQyzjXTWiOWpr1hpKdF+VJmlNKNuUPioeSaAuWRpPqN4f1YGnFoslKA5dBrFBXfkyC9UpRfi+wXYcipUwMRSPmk4Xt4CFxIQIDAQAB';

export const AGENT_EXTENSION_ID = 'gbgloaomknccnjhkmbbefclamigochmk';
