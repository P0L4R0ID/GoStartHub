const { createHash } = require('node:crypto');

// Pin the reference independently approved in the GoStartHub-Test dashboard.
const approvedTestRefDigest = '0d5389ff4fe81917f06bc2f15a11c1759e9e0173cb70d449e22061bee5498667';

function validateTestDatabaseTarget(rawUrl, ref, expectedDigest = approvedTestRefDigest) {
    if (typeof ref !== 'string' || !/^[a-z0-9]{20}$/.test(ref) ||
        createHash('sha256').update(ref).digest('hex') !== expectedDigest) {
        throw new Error('An independently approved test project reference is required');
    }
    let url;
    try {
        if (typeof rawUrl !== 'string' || /[\s\\]/.test(rawUrl)) throw new Error();
        url = new URL(rawUrl);
    } catch {
        throw new Error('A valid CR001_TEST_DATABASE_URL is required');
    }
    const direct = url.hostname === `db.${ref}.supabase.co` && url.username === 'postgres';
    const pooler = /^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) &&
        url.username === `postgres.${ref}`;
    if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
        !(direct || pooler) || !url.password || (url.port && url.port !== '5432') ||
        url.pathname !== '/postgres' || rawUrl.includes('?') || rawUrl.includes('#')) {
        throw new Error('Database URL does not identify an approved test session endpoint');
    }
    return url.href;
}

module.exports = { validateTestDatabaseTarget };
