# Creative preflight

The campaign studio exposes **Creative preflight** for owned campaigns. The authenticated endpoint is `GET /api/campaigns/:id/creative-preflight`. It checks the existing automated policy rules, budget, billing compatibility, schedule, category and destination configuration.

Local uploaded images are inspected for dimensions and file metadata. Video inspection checks the file signature and size, and leaves playback and dimensions for review. External assets are marked for review without making outbound requests. Configure a public origin using `PUBLIC_API_URL`, `APP_BASE_URL`, `PUBLIC_BASE_URL` or `PUBLIC_SITE_URL` to enable local inspection. The upload directory follows `UPLOAD_DIR` or the API working directory's `uploads` folder.

The report is advisory and does not approve, modify or launch a campaign. READY means the implemented checks passed. REVIEW indicates an unknown or warning. BLOCKED indicates a failed check. Administrative approval and actual delivery eligibility remain separate.
