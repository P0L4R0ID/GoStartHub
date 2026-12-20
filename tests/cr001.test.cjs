const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { validateTestDatabaseTarget } = require('./cr001-safety.cjs');

test('safety guard rejects unsafe targets before any connection', () => {
    const ref = 'a'.repeat(20);
    const digest = createHash('sha256').update(ref).digest('hex');
    const direct = `postgresql://postgres:fake@db.${ref}.supabase.co:5432/postgres`;
    const pooler = `postgresql://postgres.${ref}:fake@aws-0-region.pooler.supabase.com:5432/postgres`;
    assert.equal(validateTestDatabaseTarget(direct, ref, digest), direct);
    assert.equal(validateTestDatabaseTarget(pooler, ref, digest), pooler);
    assert.throws(() => validateTestDatabaseTarget(direct, ref), /independently approved/);
    assert.throws(() => validateTestDatabaseTarget(direct, undefined, digest), /independently approved/);
    for (const unsafe of [
        undefined, 'not a URL', direct.replace('postgresql:', 'https:'),
        direct.replace(ref, 'b'.repeat(20)), pooler.replace(ref, 'b'.repeat(20)),
        pooler.replace('5432', '6543'), direct.replace('supabase.co', 'supabase.co.example.invalid'),
        direct.replace(':fake', ''), direct.replace('/postgres', '/other'),
        direct + '?host=example.invalid', direct + '#fragment',
    ]) {
        assert.throws(() => validateTestDatabaseTarget(unsafe, ref, digest));
    }
});

// Execute the actual route, substituting only its infrastructure dependencies.
function loadRoute(prisma, user) {
    const file = path.join(__dirname, '../app/api/mentor/requests/[id]/accept/route.ts');
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const exports = {};
    vm.runInNewContext(code, {
        exports, console: { error() {} },
        require(name) {
            if (name === 'next/server') return { NextResponse: { json: (body, options) => ({ body, status: options?.status || 200 }) } };
            if (name === '@/lib/prisma') return { prisma };
            if (name === '@/lib/auth-helpers') return {
                verifyMentorSession: async () => user?.role === 'MENTOR' ? user : null,
                verifyUserSession: async () => user,
            };
            throw new Error(`Unexpected import: ${name}`);
        },
    });
    return (id = 'request') => exports.POST({ json: async () => ({ response: 'Accepted!' }) }, { params: Promise.resolve({ id }) });
}

function fixture({ status = 'PENDING', user = { id: 'mentor', role: 'MENTOR' }, missing = false, fail = false, initiatedBy = 'STARTUP' } = {}) {
    let row = { id: 'request', status, mentorId: 'mentor', startupId: 'startup', initiatedBy, startup: { innovatorId: 'owner' } };
    const relationships = [];
    let queue = Promise.resolve();
    const prisma = {
        mentorshipRequest: { findUnique: async () => missing ? null : { ...row } },
        $transaction(callback) {
            // A serialized fake verifies handler logic, not PostgreSQL isolation/rollback.
            const run = queue.then(async () => {
                const previous = { ...row };
                try {
                    return await callback({
                        mentorshipRequest: {
                            updateMany: async ({ where, data }) => {
                                assert.equal(where.status, 'PENDING');
                                if (row.status !== where.status) return { count: 0 };
                                row = { ...row, ...data };
                                return { count: 1 };
                            },
                            findUniqueOrThrow: async () => ({ ...row }),
                        },
                        mentorshipRelationship: { create: async ({ data }) => {
                            if (fail) throw new Error('Injected relationship failure');
                            const relationship = { id: 'relationship', ...data };
                            relationships.push(relationship);
                            return relationship;
                        } },
                    });
                } catch (error) { row = previous; throw error; }
            });
            queue = run.catch(() => {});
            return run;
        },
    };
    return { accept: loadRoute(prisma, user), relationships, row: () => row };
}

test('TC-001: pending acceptance preserves response shape', async () => {
    const f = fixture(); const result = await f.accept();
    assert.equal(result.status, 200);
    assert.equal(result.body.message, 'Mentorship request accepted');
    assert.equal(result.body.request.status, 'ACCEPTED');
    assert.equal(result.body.request.response, 'Accepted!');
    assert.equal(result.body.relationship.status, 'ACTIVE');
    assert.equal(f.relationships.length, 1);
});
test('TC-002: creation failure returns 500 (simulated rollback)', async () => {
    const f = fixture({ fail: true });
    assert.equal((await f.accept()).status, 500);
    assert.equal(f.row().status, 'PENDING');
    assert.equal(f.relationships.length, 0);
});
for (const status of ['ACCEPTED', 'REJECTED']) test(`TC-003: ${status} cannot be accepted`, async () => {
    const f = fixture({ status });
    assert.equal((await f.accept()).status, 409);
    assert.equal(f.relationships.length, 0);
    assert.equal(f.row().status, status);
});
for (const [user, expected] of [[null, 401], [{ id: 'stranger' }, 403]]) test(`TC-004: unauthorized returns ${expected}`, async () => {
    const f = fixture({ user });
    assert.equal((await f.accept()).status, expected);
    assert.equal(f.row().status, 'PENDING');
    assert.equal(f.relationships.length, 0);
});
test('TC-004: startup owner can accept mentor-initiated request', async () => {
    const f = fixture({ initiatedBy: 'MENTOR', user: { id: 'owner' } });
    assert.equal((await f.accept()).status, 200);
});
test('TC-005: nonexistent request returns 404', async () => {
    const f = fixture({ missing: true });
    assert.equal((await f.accept()).status, 404);
    assert.equal(f.relationships.length, 0);
});
test('TC-006: concurrent handler calls create one relationship (serialized fake)', async () => {
    const f = fixture();
    const results = await Promise.all([f.accept(), f.accept()]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    assert.equal(f.relationships.length, 1);
});

test('TC-002/TC-006: isolated PostgreSQL rollback and concurrency', {
    skip: process.env.CR001_RUN_POSTGRES !== '1' && 'Enable explicitly with CR001_RUN_POSTGRES=1',
}, async (t) => {
    const url = validateTestDatabaseTarget(process.env.CR001_TEST_DATABASE_URL, process.env.GOSTARTHUB_TEST_PROJECT_REF);
    const { PrismaClient } = require('@prisma/client');
    const db = new PrismaClient({ datasources: { db: { url } } });
    const suffix = randomUUID();
    const mentorId = randomUUID();
    const startupId = randomUUID();
    const requestId = randomUUID();
    let failureCode;
    try {
        const mentor = await db.user.create({ data: { id: mentorId, email: `cr001-${suffix}@example.invalid`, password: 'test-only', role: 'MENTOR' } });
        await db.startup.create({ data: { id: startupId, title: suffix, description: 'Test', category: 'Test', stage: 'Test', projectType: 'Individual', contactLinkedIn: '', contactEmail: 'test@example.invalid', teamMembers: '[]', pitchDeck: '' } });
        const request = await db.mentorshipRequest.create({ data: { id: requestId, mentorId, startupId, initiatedBy: 'STARTUP' } });
        const failing = {
            mentorshipRequest: db.mentorshipRequest,
            $transaction: callback => db.$transaction(tx => callback({
                mentorshipRequest: tx.mentorshipRequest,
                // Actual database foreign-key failure after the conditional update.
                mentorshipRelationship: { create: async ({ data }) => {
                    try {
                        return await tx.mentorshipRelationship.create({ data: { ...data, mentorId: `missing-${suffix}` } });
                    } catch (error) {
                        failureCode = error.code;
                        throw error;
                    }
                } },
            })),
        };
        assert.equal((await loadRoute(failing, mentor)(request.id)).status, 500);
        assert.equal(failureCode, 'P2003');
        assert.equal((await db.mentorshipRequest.findUniqueOrThrow({ where: { id: request.id } })).status, 'PENDING');
        assert.equal(await db.mentorshipRelationship.count({ where: { startupId } }), 0);
        t.diagnostic('Rollback: HTTP 500 from P2003, request PENDING, zero relationships');
        const accept = loadRoute(db, mentor);
        const results = await Promise.all([accept(request.id), accept(request.id)]);
        assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
        assert.equal(results.find(result => result.status === 200).body.relationship.status, 'ACTIVE');
        assert.equal(await db.mentorshipRelationship.count({ where: { startupId, mentorId, status: 'ACTIVE' } }), 1);
        assert.equal(await db.mentorshipRelationship.count({ where: { startupId } }), 1);
        assert.equal((await db.mentorshipRequest.findUniqueOrThrow({ where: { id: requestId } })).status, 'ACCEPTED');
        t.diagnostic('Concurrency: HTTP 200 and 409, one ACTIVE relationship, request ACCEPTED');
    } finally {
        try {
            await db.$transaction([
                db.startup.deleteMany({ where: { id: startupId, title: suffix } }),
                db.user.deleteMany({ where: { id: mentorId, email: `cr001-${suffix}@example.invalid` } }),
            ]);
            assert.equal(await db.user.count({ where: { id: mentorId } }), 0);
            assert.equal(await db.startup.count({ where: { id: startupId } }), 0);
            assert.equal(await db.mentorshipRequest.count({ where: { id: requestId } }), 0);
            assert.equal(await db.mentorshipRelationship.count({ where: { startupId } }), 0);
            t.diagnostic('Cleanup verified: zero disposable users, startups, requests and relationships remain');
        } finally {
            await db.$disconnect();
        }
    }
});
