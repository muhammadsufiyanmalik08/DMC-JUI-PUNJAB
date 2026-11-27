# Firestore Security Specification

## 1. Data Invariants
1. `stats/supporters_v2` is the sole public counter document. Listing `/stats` is denied.
2. `stats/supporters_v2` can only be initialized at `0` (or `1` on the first image download) with server timestamp `request.time` and exact keys `['count', 'updatedAt']`.
3. Subsequent public updates to `stats/supporters_v2` must only modify `['count', 'updatedAt']`, enforce `updatedAt == request.time`, and increment `count` by exactly `+1` (`existing().count >= 0 && incoming().count == existing().count + 1`). Verified admins may reset `count` to `0`.
4. `campaign_config/active` is publicly readable via single-document `get` (listing `/campaign_config` is denied) and writable exclusively by the verified administrator (`muhammadsufiyanmalik08@gmail.com` with `email_verified == true`).
5. All writes to `campaign_config/active` enforce strict key allowlists, string length boundaries, bounded `slideUrls` list (`<= 20` items), safe URL patterns, `updatedAt == request.time`, and `updatedByUid == request.auth.uid`.
6. `gallery_images/{imageId}` stores only image URLs and metadata (no separate gallery counter). Readable/listable, creatable, and deletable exclusively by the verified administrator (`muhammadsufiyanmalik08@gmail.com` with `email_verified == true`), enforcing strict key allowlists, dimensions (`1..1920`), `sizeBytes <= 1048576` (`< 1 MB`), safe HTTPS/relative URLs, `createdAt == request.time`, and `createdByUid == request.auth.uid`. Updates are denied.
7. `campaign_frames/{frameId}` stores PNG frame metadata. Readable/listable, creatable, and deletable exclusively by the verified administrator, enforcing strict key allowlists, dimensions (`200..8000`), `sizeBytes <= 15728640` (`<= 15 MB`), safe HTTPS/relative URLs, `createdAt == request.time`, and `createdByUid == request.auth.uid`. Updates are denied.
8. All other collections and paths are denied by default.
