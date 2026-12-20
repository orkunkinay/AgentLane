import test from 'node:test';
import assert from 'node:assert/strict';
import { assessReport, checkDatabase, expectedPackages } from '../scripts/qualify-images.mjs';

const id = 'sha256:' + 'b'.repeat(64);
function fixture(role = 'runtime', architecture = 'arm64') {
  const pkg = (values) =>
    values.map((s) => {
      const [Name, Version] = s.split('=');
      return { Name, Version };
    });
  const { os, npm } = expectedPackages(role, architecture);
  const params = { role, id, architecture };
  const report = {
    Metadata: { ImageID: id, ImageConfig: { architecture }, OS: { Family: 'wolfi' } },
    Results: [
      { Class: 'os-pkgs', Type: 'wolfi', Packages: pkg(os) },
      { Class: 'lang-pkgs', Type: 'node-pkg', Packages: pkg(npm) },
    ],
  };
  return { report, params };
}

test('each image role and architecture has a complete, distinct package lock', () => {
  for (const role of ['runtime', 'egress']) {
    for (const arch of ['arm64', 'amd64']) {
      const { report, params } = fixture(role, arch);
      const counts = assessReport(report, params);
      assert.equal(counts.os, role === 'egress' ? 25 : arch === 'amd64' ? 83 : 81);
      assert.equal(counts.npm, role === 'egress' ? 2 : 4);
      assert.equal(counts.critical + counts.high, 0);
      assert.throws(() =>
        assessReport(report, { ...params, role: role === 'runtime' ? 'egress' : 'runtime' }),
      );
    }
  }
});

test('unfixed findings, missing scanners, extra code, drift and unrelated reports stop qualification', () => {
  for (const change of [
    (r) => {
      r.Metadata.ImageID = 'sha256:' + 'a'.repeat(64);
    },
    (r) => {
      r.Metadata.ImageConfig.architecture = 'amd64';
    },
    (r) => {
      r.Metadata.OS.Family = 'unknown';
    },
    (r) => r.Results.shift(),
    (r) => r.Results.pop(),
    (r) => {
      r.Results[0].Packages[0].Version = '99';
    },
    (r) => r.Results[1].Packages.push({ Name: 'unexpected', Version: '1.0.0' }),
    (r) => r.Results.push({ Class: 'lang-pkgs', Type: 'jar' }),
    (r) => {
      r.Results[0].Vulnerabilities = [{ Severity: 'CRITICAL' }];
    },
    (r) => {
      r.Results[1].Vulnerabilities = [{ Severity: 'HIGH', FixedVersion: '' }];
    },
  ]) {
    const { report, params } = fixture();
    change(report);
    assert.throws(() => assessReport(report, params));
  }
});

test('qualification requires a recent vulnerability database with an unexpired refresh window', () => {
  const t = Date.parse('2026-12-19T20:30Z');
  const metadata = { Version: 2, UpdatedAt: '2026-12-19T12:00Z', NextUpdate: '2026-12-20T12:00Z' };
  assert.equal(checkDatabase(metadata, t).updated, metadata.UpdatedAt);
  for (const invalid of [
    { Version: 1 },
    { UpdatedAt: 'yesterday' },
    { UpdatedAt: '2026-12-19T22:00Z' },
    { UpdatedAt: '2026-12-18T20:30Z' },
    { NextUpdate: '2026-12-19T20:30Z' },
  ])
    assert.throws(() => checkDatabase({ ...metadata, ...invalid }, t));
});
