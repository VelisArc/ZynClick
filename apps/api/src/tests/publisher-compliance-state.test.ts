import assert from 'node:assert/strict';
import test from 'node:test';
import { PublisherStatus } from '@prisma/client';
import { resolveComplianceStatus } from '../utils/publisher-compliance-state';

test('compliance scans preserve bans and cannot grant approval', () => {
    const clean = { domainVerified: true, checksPassed: true, contentClean: true, previouslyVerified: true };
    assert.equal(resolveComplianceStatus({ ...clean, previous: PublisherStatus.BANNED }), PublisherStatus.BANNED);
    assert.equal(resolveComplianceStatus({ ...clean, previous: PublisherStatus.REJECTED }), PublisherStatus.REJECTED);
    assert.equal(resolveComplianceStatus({ ...clean, previous: PublisherStatus.PENDING }), PublisherStatus.PENDING);
    assert.equal(resolveComplianceStatus({ ...clean, previous: PublisherStatus.APPROVED }), PublisherStatus.APPROVED);
    assert.equal(resolveComplianceStatus({ ...clean, previous: PublisherStatus.APPROVED, checksPassed: false }), PublisherStatus.PENDING);
    assert.equal(resolveComplianceStatus({ ...clean, previous: PublisherStatus.APPROVED, checksPassed: false, contentClean: false }), PublisherStatus.BANNED);
});
