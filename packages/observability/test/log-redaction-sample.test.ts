import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/index.ts';

/**
 * PRG-17 & SEC-T-14 Verification Suite:
 * Asserts a sample of 1,000 synthetic log records across all processes (api, worker, scheduler):
 * 1. Contains zero values matching sensitive credentials (JWT, refresh token, password, API key, MFA secret).
 * 2. Every line carries requestId or jobId, and buildSha.
 */

const CREDENTIAL_CORPUS = [
  'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCIsImtpZCI6ImFiY2QxMjM0In0.eyJzdWIiOiJ1In0.c2lnbmF0dXJlLXZhbHVl',
  'q8Zr0w3V1b7xYp2Nn4Ld6Hk9Jm5Tc1Gs8Fe0Ua3Wz7',
  'P@ssw0rd123!Secure#Payload',
  'tsk_live_4f9c2b7e1a8d6c3b5e0f9a2d7c4b1e8f',
  'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
  '984321', // TOTP code
];

describe('PRG-17: 1,000 Log Record Redaction & Correlation Verification', () => {
  it('samples 1,000 log records across api, worker, and scheduler without leaking credentials', () => {
    const lines: string[] = [];
    const buildSha = '4f1c9ab';

    const apiLogger = createLogger({
      service: 'api',
      buildSha,
      destination: { write: (s: string) => void lines.push(s) },
    });

    const workerLogger = createLogger({
      service: 'worker',
      buildSha,
      destination: { write: (s: string) => void lines.push(s) },
    });

    const schedulerLogger = createLogger({
      service: 'scheduler',
      buildSha,
      destination: { write: (s: string) => void lines.push(s) },
    });

    // Generate 1,000 synthetic log lines
    for (let i = 0; i < 1000; i++) {
      const cred = CREDENTIAL_CORPUS[i % CREDENTIAL_CORPUS.length]!;

      if (i % 3 === 0) {
        // API process record
        apiLogger.info(
          {
            requestId: `req-${i}`,
            userId: `usr-${i}`,
            headers: { authorization: `Bearer ${cred}`, cookie: `ts_rt=${cred}` },
            body: { password: cred, token: cred },
          },
          'HTTP request handled',
        );
      } else if (i % 3 === 1) {
        // Worker process record
        workerLogger.info(
          {
            jobId: `job-${i}`,
            queue: 'analytics',
            jobType: 'analytics.compute_indicators',
            payload: { secret: cred, apiKey: cred },
          },
          'Job batch processed',
        );
      } else {
        // Scheduler process record (either carries jobId for scheduled job dispatch or requestId for poll)
        schedulerLogger.info(
          {
            jobId: `sched-job-${i}`,
            scheduleCode: 'eod.pipeline',
            details: { mfaSecret: cred, refreshToken: cred },
          },
          'Scheduled fire dispatched',
        );
      }
    }

    expect(lines.length).toBe(1000);

    // Verify 1: No credential appears un-redacted in any of the 1,000 serialized log lines
    for (const cred of CREDENTIAL_CORPUS) {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        expect(line).not.toContain(cred);
      }
    }

    // Verify 2: Every line carries build_sha and (requestId or jobId)
    for (let i = 0; i < lines.length; i++) {
      const parsed = JSON.parse(lines[i]!);
      expect(parsed.build_sha).toBe(buildSha);
      const hasCorrelation = Boolean(parsed.requestId || parsed.jobId);
      expect(hasCorrelation).toBe(true);
      expect(parsed.service).toBeDefined();
    }
  });
});
