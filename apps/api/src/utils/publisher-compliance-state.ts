import { PublisherStatus } from '@prisma/client';

/** Scans can suspend delivery, while explicit review controls existing restrictions. */
export function resolveComplianceStatus(input: {
    previous: PublisherStatus;
    domainVerified: boolean;
    checksPassed: boolean;
    contentClean: boolean;
    previouslyVerified: boolean;
}): PublisherStatus {
    if (input.previous === PublisherStatus.BANNED || !input.contentClean) return PublisherStatus.BANNED;
    if (input.previous === PublisherStatus.REJECTED) return PublisherStatus.REJECTED;
    if (!input.domainVerified || !input.checksPassed) return PublisherStatus.PENDING;
    return input.previous === PublisherStatus.APPROVED && input.previouslyVerified
        ? PublisherStatus.APPROVED : PublisherStatus.PENDING;
}
