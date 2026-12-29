import test from 'node:test';
import assert from 'node:assert/strict';
import { LeaseStore, runWithJobLease } from '../lib/job-lease';

function memoryStore(): LeaseStore {
    const entries = new Map<string, string>();
    return {
        async acquire(key, token) {
            if (entries.has(key)) return false;
            entries.set(key, token);
            return true;
        },
        async renew(key, token) { return entries.get(key) === token; },
        async release(key, token) { if (entries.get(key) === token) entries.delete(key); },
    };
}

test('contending workers skip the same job and can acquire after release', async () => {
    const store = memoryStore();
    let finish!: () => void;
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const first = runWithJobLease('job', async () => {
        started();
        await new Promise<void>(resolve => { finish = resolve; });
        return 42;
    }, { store });
    await ready;
    assert.deepEqual(await runWithJobLease('job', async () => 0, { store }), { acquired: false });
    finish();
    assert.deepEqual(await first, { acquired: true, value: 42 });
    assert.deepEqual(await runWithJobLease('job', async () => 1, { store }), { acquired: true, value: 1 });
});

test('failed tasks release their lease and acquisition failures propagate', async () => {
    const store = memoryStore();
    await assert.rejects(runWithJobLease('job', async () => { throw new Error('task failed'); }, { store }), /task failed/);
    assert.deepEqual(await runWithJobLease('job', async () => true, { store }), { acquired: true, value: true });
    const unavailable = { ...store, acquire: async () => { throw new Error('unavailable'); } };
    await assert.rejects(runWithJobLease('job', async () => true, { store: unavailable }), /unavailable/);
});

test('a lost renewal is reported even if the task finishes', async () => {
    const store = { ...memoryStore(), renew: async () => false };
    await assert.rejects(runWithJobLease('job', async () => {
        await new Promise(resolve => setTimeout(resolve, 160));
    }, { store, ttlMs: 300 }), /lease lost/);
});
