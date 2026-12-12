const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const path = require('node:path');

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
    skip: !process.env.CR001_TEST_DATABASE_URL && 'CR001_TEST_DATABASE_URL unavailable; real database verification not performed',
}, async () => {
    // Explicit opt-in; never fall back to the application DATABASE_URL.
    const url = new URL(process.env.CR001_TEST_DATABASE_URL);
    assert.match(url.pathname, /cr001_test/i, 'Use a dedicated cr001_test database');
    const { PrismaClient } = require('@prisma/client');
    const db = new PrismaClient({ datasources: { db: { url: url.href } } });
    const suffix = require('node:crypto').randomUUID();
    let mentor, startup;
    try {
        mentor = await db.user.create({ data: { email: `cr001-${suffix}@example.invalid`, password: 'test-only', role: 'MENTOR' } });
        startup = await db.startup.create({ data: { title: suffix, description: 'Test', category: 'Test', stage: 'Test', projectType: 'Individual', contactLinkedIn: '', contactEmail: 'test@example.invalid', teamMembers: '[]', pitchDeck: '' } });
        const request = await db.mentorshipRequest.create({ data: { mentorId: mentor.id, startupId: startup.id, initiatedBy: 'STARTUP' } });
        const failing = {
            mentorshipRequest: db.mentorshipRequest,
            $transaction: callback => db.$transaction(tx => callback({
                mentorshipRequest: tx.mentorshipRequest,
                // Actual database foreign-key failure after the conditional update.
                mentorshipRelationship: { create: ({ data }) => tx.mentorshipRelationship.create({ data: { ...data, mentorId: `missing-${suffix}` } }) },
            })),
        };
        assert.equal((await loadRoute(failing, mentor)(request.id)).status, 500);
        assert.equal((await db.mentorshipRequest.findUniqueOrThrow({ where: { id: request.id } })).status, 'PENDING');
        assert.equal(await db.mentorshipRelationship.count({ where: { startupId: startup.id } }), 0);
        const accept = loadRoute(db, mentor);
        const results = await Promise.all([accept(request.id), accept(request.id)]);
        assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
        assert.equal(await db.mentorshipRelationship.count({ where: { startupId: startup.id } }), 1);
    } finally {
        if (startup) await db.startup.delete({ where: { id: startup.id } });
        if (mentor) await db.user.delete({ where: { id: mentor.id } });
        await db.$disconnect();
    }
});
