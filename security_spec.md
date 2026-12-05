# Firestore Security Specification (MockAI / Coach.AI)

## 1. Data Invariants
1. **User Profile Ownership & PII Isolation**: `/users/{userId}` documents contain PII (`email`, `name`, `picture`) and are restricted strictly to `request.auth.uid == userId` for `get`, `create`, `update`, and `delete`. Listing `/users` is unconditionally denied (`allow list: if false`).
2. **Email Verification Mandate**: All write operations require `request.auth.token.email_verified == true`.
3. **Master Gate Relational Sync**: Every `/users/{userId}/sessions/{sessionId}` document requires the parent `/users/{userId}` document to exist with `uid == request.auth.uid`.
4. **Immutable Sessions**: Completed interview sessions are append-only historical records (`allow update: if false`).
5. **Strict Schema & Volumetric Bounds**: All strings have `.size()` limits, IDs match `^[a-zA-Z0-9_\-]+$` (<= 128 chars), `results` is bounded to `<= 30` elements with first-element key checks, and unknown fields are rejected (`hasAll` + `hasOnly`).
6. **Temporal Integrity**: `createdAt` on create and `updatedAt` on create/update must equal `request.time`; `createdAt`, `uid`, and `email` are immutable after creation.

## 2. The "Dirty Dozen" Adversarial Payloads
1. Shadow field injection (`isAdmin: true`) on user create -> `PERMISSION_DENIED`
2. Unverified email write (`email_verified: false`) -> `PERMISSION_DENIED`
3. Identity spoofing on user create (`uid` != `request.auth.uid`) -> `PERMISSION_DENIED`
4. Cross-user PII read (`get` on another user's `/users/{victimId}`) -> `PERMISSION_DENIED`
5. User directory enumeration (`list` on `/users`) -> `PERMISSION_DENIED`
6. Immutable field tampering (`email` or `createdAt` on user update) -> `PERMISSION_DENIED`
7. Client timestamp forgery (`createdAt != request.time`) -> `PERMISSION_DENIED`
8. Orphaned session creation without existing parent `/users/{uid}` -> `PERMISSION_DENIED`
9. ID poisoning (200-char or invalid-character `sessionId`) -> `PERMISSION_DENIED`
10. Session cross-owner spoofing (`userId != request.auth.uid`) -> `PERMISSION_DENIED`
11. Array volumetric exhaustion (>30 items) or invalid first element type -> `PERMISSION_DENIED`
12. Historical session mutation attempt (`update` on session) -> `PERMISSION_DENIED`
