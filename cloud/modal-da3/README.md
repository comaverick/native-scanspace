# ScanSpace Cloud DA3 Worker (Modal Free Tier)

Serverless GPU endpoint that upgrades uploaded `raw_scan.scraw` bundles using **`depth-anything/DA3NESTED-GIANT-LARGE-1.1`** + ScanSpace TSDF reconstruction (`mesh_da3.bin`).

Modal's starter tier includes **\$30/month in free serverless GPU credits** (~5,000+ scans/month on L4 at ~\$0.005/scan).

## 4-Step Deploy

1. **Install Modal CLI** (requires Python 3.9+):
   ```powershell
   pip install modal
   ```
2. **Sign in / link your free Modal account:**
   ```powershell
   modal token new
   ```
3. **Deploy the worker from the repo root:**
   ```powershell
   modal deploy cloud/modal-da3/modal_app.py
   ```
   Copy the HTTPS URL printed for `DA3Worker.enhance_scan` (e.g. `https://<workspace>--scanspace-da3-da3worker-enhance-scan.modal.run`).
4. **Enable it in your Expo app (`.env` in project root):**
   ```env
   EXPO_PUBLIC_DA3_CLOUD_URL=https://<workspace>--scanspace-da3-da3worker-enhance-scan.modal.run
   ```
   Restart `npx expo start` (or include `.env` in your next EAS / local build). Every completed iPhone scan will automatically upgrade in ~15–25s after uploading!
