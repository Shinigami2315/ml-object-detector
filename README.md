# YOLOv11n Multi-Model Object Detection Website

Full-stack object detection web platform integrating three custom YOLOv11n models (`airpods.onnx`, `soldering-iron.onnx`, `arduino-nano.onnx`) via client-side ONNX Runtime Web, backed by Supabase (PostgreSQL, Auth, RLS) and deployed on Vercel.

## Live Links
- **Production Website (Vercel):** https://mlcarino-object-detector.vercel.app
- **GitHub Repository:** https://github.com/Shinigami2315/ml-object-detector

## Tech Stack & Dependencies
- **Frontend:** HTML5, CSS3, Vanilla JavaScript, ONNX Runtime Web (`onnxruntime-web`)
- **Backend / Config:** Node.js (`local.cjs` local server, `api/config.js` Vercel serverless config)
- **Database & Auth:** Supabase PostgreSQL (`profiles`, `detections`, `feedback` with Row Level Security)

## Environment Configuration
Configure in `.env` locally or in Vercel Project Settings -> Environment Variables:
- `SUPABASE_URL=<your-supabase-project-url>`
- `SUPABASE_ANON_KEY=<your-supabase-anon-public-key>`

## Local Execution Steps
1. `npm install`
2. `node local.cjs`
3. Open `http://localhost:3000` in your browser.
