import { describe, expect, it } from 'vitest';

import { areaLabel, homeFor, navFor, roleFromLabels, whoamiPath } from './access';

describe('roleFromLabels', () => {
  it('reads the label the server gates on', () => {
    expect(roleFromLabels(['admin'])).toBe('admin');
    expect(roleFromLabels(['ngo'])).toBe('ngo');
    expect(roleFromLabels(['beta', 'ngo'])).toBe('ngo');
  });

  it('prefers admin when an account holds both', () => {
    expect(roleFromLabels(['ngo', 'admin'])).toBe('admin');
  });

  it('grants nothing for anything else', () => {
    expect(roleFromLabels([])).toBeNull();
    expect(roleFromLabels(['member'])).toBeNull();
    // The labels are compared exactly, as the server compares them.
    expect(roleFromLabels(['Admin', 'NGO', 'ngo '])).toBeNull();
    expect(roleFromLabels(undefined)).toBeNull();
    expect(roleFromLabels(null)).toBeNull();
  });
});

describe('navigation by role', () => {
  it('shows an NGO account the planting console and nothing else', () => {
    expect(navFor('ngo').map((n) => n.to)).toEqual(['/planting']);
  });

  it('shows an administrator every page, planting included', () => {
    const paths = navFor('admin').map((n) => n.to);
    expect(paths).toContain('/planting');
    expect(paths).toContain('/queue');
    expect(paths).toContain('/redemptions');
    expect(paths).toContain('/audit');
  });

  it('keeps every admin page out of the NGO menu', () => {
    const ngo = new Set(navFor('ngo').map((n) => n.to));
    for (const item of navFor('admin')) {
      expect(ngo.has(item.to)).toBe(item.to === '/planting');
    }
  });

  it('gives every entry a label to click on', () => {
    for (const role of ['admin', 'ngo'] as const) {
      for (const item of navFor(role)) expect(item.label.length).toBeGreaterThan(2);
    }
  });
});

describe('where a role starts', () => {
  it('sends each role to a page its own menu contains', () => {
    for (const role of ['admin', 'ngo'] as const) {
      expect(navFor(role).some((n) => n.to === homeFor(role))).toBe(true);
    }
    expect(homeFor('ngo')).toBe('/planting');
  });
});

describe('whoamiPath', () => {
  it('checks each role against the route its own label opens', () => {
    expect(whoamiPath('admin')).toBe('/admin/whoami');
    expect(whoamiPath('ngo')).toBe('/ngo/whoami');
  });
});

describe('areaLabel', () => {
  it('never calls an NGO account an administrator', () => {
    expect(areaLabel('admin')).toBe('Admin');
    expect(areaLabel('ngo')).toBe('Planting');
  });
});
