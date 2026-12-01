/** Types for the runtime side of ./service.mjs, which the app's entry imports. */
export interface ServiceInput {
  publicOrigin: string;
  jwtSigningKeyCurrent: { expose(): string };
  jwtSigningKeyPrevious?: { expose(): string } | undefined;
  mfaEncryptionKey: { expose(): string };
  cursorSecret: { expose(): string };
  opsMetricsToken: { expose(): string };
}

declare const service: {
  load(): { db: { url: string } };
  input(): ServiceInput;
  port(): number;
};

export default service;
