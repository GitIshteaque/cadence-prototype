# Cadence Firestore Security Specification

## 1. Data Invariants

1. **Private Workspace Root**: Every `/users/{userId}` document belongs exclusively to `request.auth.uid == userId` with a verified email (`request.auth.token.email_verified == true`). PII (`email`, `displayName`) is never readable by any other authenticated or unauthenticated caller.
2. **Master Gate Parent Integrity**: No `CandidateProfile` (`/users/{userId}/profiles/{profileId}`) or `JobApplication` (`/users/{userId}/jobs/{jobId}`) document can be created or modified unless the parent `/users/{userId}` document exists and its `ownerId == request.auth.uid`.
3. **Immutable Ownership & Temporal Integrity**: `ownerId` and `createdAt` are immutable after creation; `createdAt == request.time` on create and `updatedAt == request.time` on update.
4. **Strict Payload Boundaries**: Every string field enforces exact `maxLength` constraints synced with `firebase-blueprint.json`; arrays enforce strict `.size() <= MAX` limits; unknown shadow keys are rejected on create and update via `hasOnly`.
5. **Terminal State Locking**: Once a `JobApplication` reaches `stage == 'signed'`, subsequent client updates are rejected.
6. **Rule-Enforced List Queries**: `allow list` on subcollections explicitly enforces `resource.data.ownerId == request.auth.uid` rather than delegating filtering to client queries.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)

1. **Cross-Tenant Profile Read**: User B attempts `get` on `/users/userA/profiles/master`.
2. **Cross-Tenant Job List**: User B attempts `list` on `/users/userA/jobs`.
3. **Identity Spoofing on Create**: User A attempts to create `/users/userA/jobs/job1` with `ownerId: "userB"`.
4. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts to create `/users/userA`.
5. **Shadow Field Injection (Create)**: User A creates `/users/userA/jobs/job1` including undeclared `"isAdmin": true`.
6. **Shadow Field Injection (Update)**: User A updates `/users/userA/jobs/job1` adding undeclared `"bypassGate": true`.
7. **ID Poisoning**: User A attempts to create `/users/userA/jobs/../../../etc/passwd` or a 300-character invalid ID.
8. **Denial-of-Wallet Oversized String**: User A submits a 50,000-character `title` on `JobApplication` (exceeding `maxLength: 240`).
9. **Unbounded Array Injection**: User A submits 100 entries in `requirements` (exceeding max 40) or invalid element type (`requirements: [12345]`).
10. **Client-Spoofed Timestamp**: User A creates a `JobApplication` with a backdated client timestamp instead of `request.time`.
11. **Immutable Field Tampering**: User A attempts to update `ownerId` or `createdAt` on an existing `JobApplication`.
12. **Terminal State Violation**: User A attempts to modify `stage` or `notes` on a `JobApplication` whose existing `stage == 'signed'`.
