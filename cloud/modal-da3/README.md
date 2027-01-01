# ScanSpace Cloud Worker (Modal)

Turns an uploaded scan (`raw_scan.scraw`, `raw_geo.scraw`) into the room the app shows, in three stages:

1. **The room** (about 5 minutes): depths with `depth-anything/DA3NESTED-GIANT-LARGE-1.1`, one mesh, its photos.
2. **Cleaned up** (about 5 more): furniture cut out, holes, floor, ceiling and walls filled. The app opens the room.
3. **Crisp furniture** (about 15 more, switch `CRISP`): the furniture is learnt from the photos as Gaussian splats
   (`crisp.py`, `../splat-test`). The app puts it in by itself, also when the room is already open. If this stage fails,
   the solid furniture stays.

Costs come out of Modal's free $30 a month: see `modal billing report --for today`.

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
   Restart `npx expo start` (or include `.env` in your next EAS / local build). Every completed iPhone scan is then sent to the worker.
