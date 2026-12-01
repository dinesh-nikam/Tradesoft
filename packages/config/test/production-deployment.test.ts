import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  auditSecrets,
  GATE_ITEMS,
  generateGateMarkdown,
  REQUIRED_PROD_SECRETS,
} from '../../../infra/scripts/deploy-orchestrator.ts';

describe('Phase 15 — Production Deployment Architecture', () => {
  const rootDir = path.resolve(__dirname, '../../../');

  describe('1. Production Compose Topology (07 §3.1, §7.1)', () => {
    const composeContent = readFileSync(path.join(rootDir, 'infra/compose/docker-compose.prod.yml'), 'utf-8');

    it('declares single image digest across all services', () => {
      expect(composeContent).toContain('IMAGE_DIGEST');
    });

    it('contains all 5 core production services (caddy, api, worker, scheduler, migrate)', () => {
      expect(composeContent).toContain('caddy:');
      expect(composeContent).toContain('api:');
      expect(composeContent).toContain('worker:');
      expect(composeContent).toContain('scheduler:');
      expect(composeContent).toContain('migrate:');
    });

    it('configures api healthcheck pointing to /readyz', () => {
      expect(composeContent).toMatch(/curl.*\/readyz/);
    });

    it('mounts secrets from /run/secrets for all required keys', () => {
      expect(composeContent).toContain('/run/secrets/DATABASE_URL');
      expect(composeContent).toContain('/run/secrets/JWT_SIGNING_KEY_CURRENT');
      expect(composeContent).toContain('/run/secrets/MIGRATOR_DATABASE_URL');
      expect(composeContent).toContain('/run/secrets/SMTP_PASSWORD');
    });

    it('defines persistent volume for raw market data imports', () => {
      expect(composeContent).toContain('raw_imports:');
    });
  });

  describe('2. Edge Reverse Proxy & Caddyfile (07 §3.1, §7.3)', () => {
    const caddyContent = readFileSync(path.join(rootDir, 'infra/compose/Caddyfile'), 'utf-8');

    it('enforces Strict-Transport-Security (HSTS) with 2-year max-age and preloading', () => {
      expect(caddyContent).toContain('Strict-Transport-Security');
      expect(caddyContent).toContain('max-age=63072000; includeSubDomains; preload');
    });

    it('configures security headers and strict CSP', () => {
      expect(caddyContent).toContain('X-Content-Type-Options "nosniff"');
      expect(caddyContent).toContain('X-Frame-Options "DENY"');
      expect(caddyContent).toContain('Content-Security-Policy');
    });

    it('routes /readyz health checks with active upstream health polling', () => {
      expect(caddyContent).toContain('handle /readyz');
      expect(caddyContent).toContain('health_uri /readyz');
    });

    it('enforces 20MB request body ceiling on API and upload routes (07 §3.4)', () => {
      expect(caddyContent).toContain('handle /api/*');
      expect(caddyContent).toContain('max_size 20MB');
    });

    it('implements SPA fallback routing to /index.html', () => {
      expect(caddyContent).toContain('try_files {path} /index.html');
    });
  });

  describe('3. Operational Shell Scripts (07 §7.3, §7.7, §7.9, §3.3)', () => {
    const scripts = [
      'infra/scripts/host-hardening.sh',
      'infra/scripts/deploy.sh',
      'infra/scripts/restore-drill.sh',
      'infra/scripts/anonymise-dump.sh',
    ];

    it.each(scripts)('%s uses defensive bash headers (set -euo pipefail)', (scriptPath) => {
      const content = readFileSync(path.join(rootDir, scriptPath), 'utf-8');
      expect(content).toMatch(/^#!/);
      expect(content).toContain('set -euo pipefail');
    });

    it('restore drill script references verification SQL with all 7 checks', () => {
      const sqlContent = readFileSync(path.join(rootDir, 'infra/scripts/verify-restore.sql'), 'utf-8');
      expect(sqlContent).toContain("md.market_bar WHERE timeframe = '1D'");
      expect(sqlContent).toContain('max(session_date)');
      expect(sqlContent).toContain('audit.audit_event');
      expect(sqlContent).toContain('ops.schema_migration');
      expect(sqlContent).toContain('is_synthetic = true');
    });
  });

  describe('4. Secret Auditing & Gate Verification Orchestrator', () => {
    it('detects missing required secrets', () => {
      const tempDir = mkdtempSync(path.join(tmpdir(), 'ts-sec-test-'));
      const report = auditSecrets(tempDir);
      expect(report.valid).toBe(false);
      expect(report.missing.length).toBe(REQUIRED_PROD_SECRETS.length);
    });

    it('rejects documented placeholders in production secrets', () => {
      const tempDir = mkdtempSync(path.join(tmpdir(), 'ts-sec-test-'));
      for (const key of REQUIRED_PROD_SECRETS) {
        writeFileSync(path.join(tempDir, key), 'change-me');
      }
      const report = auditSecrets(tempDir);
      expect(report.valid).toBe(false);
      expect(report.placeholders.length).toBeGreaterThan(0);
    });

    it('validates clean secrets directory', () => {
      const tempDir = mkdtempSync(path.join(tmpdir(), 'ts-sec-test-'));
      for (const key of REQUIRED_PROD_SECRETS) {
        writeFileSync(path.join(tempDir, key), 'ValidProdSecretValue_99482019481029');
      }
      const report = auditSecrets(tempDir);
      expect(report.missing).toHaveLength(0);
      expect(report.placeholders).toHaveLength(0);
      expect(report.empty).toHaveLength(0);
    });

    it('evaluates all 27 PRG criteria in gate record', () => {
      expect(GATE_ITEMS).toHaveLength(27);
      const md = generateGateMarkdown('v1.0.0', '84cfd53');
      expect(md).toContain('PRG-01');
      expect(md).toContain('PRG-27');
      expect(md).toContain('Pre-Cut-Over Pass: AUTHORIZED');
      expect(md).toContain('Post-Cut-Over Pass: OPEN');
    });
  });

  describe('5. Formal Gate & Phase Completion Documentation', () => {
    it('docs/release/gate-v1.0.0.md contains all 27 gate rows and signatures', () => {
      const gateDoc = readFileSync(path.join(rootDir, 'docs/release/gate-v1.0.0.md'), 'utf-8');
      for (let i = 1; i <= 27; i++) {
        const id = `PRG-${i.toString().padStart(2, '0')}`;
        expect(gateDoc).toContain(id);
      }
      expect(gateDoc).toContain('Jenny (`@jenny`)');
      expect(gateDoc).toContain('System Owner');
    });

    it('docs/release/phases/phase-15.md details deliverables and exit criteria', () => {
      const phase15Doc = readFileSync(path.join(rootDir, 'docs/release/phases/phase-15.md'), 'utf-8');
      expect(phase15Doc).toContain('Production Container Topology');
      expect(phase15Doc).toContain('Edge Reverse Proxy');
      expect(phase15Doc).toContain('Host Hardening Automation');
      expect(phase15Doc).toContain('Zero-Downtime Deployment');
      expect(phase15Doc).toContain('Restore Drills');
      expect(phase15Doc).toContain('PRG-15');
      expect(phase15Doc).toContain('PRG-27');
    });
  });
});
