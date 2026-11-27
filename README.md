# DMC JUI Punjab — Profile Campaign Studio

Official Profile Campaign Studio web application built with React, TypeScript, Tailwind CSS, Vite, and Firebase (Firestore, Storage, and Google Authentication).

## Deployment Architecture

- **Frontend Hosting**: Netlify (`npm run build` -> `dist/`, configured in `netlify.toml` and `public/_redirects` for SPA routing).
- **Database & Storage**: Existing Firebase project (`Firestore` + `Firebase Storage` + `Firebase Google Auth`).
- **Source Control & CI/CD**: GitHub connected to Netlify for automatic deployments on push.

## 1. GitHub Setup (No Credentials Committed)

`firebase-applet-config.json` and `.env*` files are excluded via `.gitignore` so no API keys or credentials are ever pushed to GitHub.

```bash
git init
git add .
git commit -m "Prepare DMC JUI Punjab Campaign Studio for production"
git branch -M main
git remote add origin https://github.com/<your-username>/<your-repo>.git
git push -u origin main
```

## 2. Netlify Deployment Setup

1. In Netlify, click **Add new site -> Import an existing project** and select your GitHub repository.
2. Netlify will automatically read `netlify.toml`:
   - **Build command**: `npm run build`
   - **Publish directory**: `dist`
3. Under **Site configuration -> Environment variables**, add your existing Firebase Web App values (found in Firebase Console -> Project Settings):
   - `VITE_FIREBASE_API_KEY`
   - `VITE_FIREBASE_AUTH_DOMAIN`
   - `VITE_FIREBASE_PROJECT_ID`
   - `VITE_FIREBASE_STORAGE_BUCKET`
   - `VITE_FIREBASE_MESSAGING_SENDER_ID`
   - `VITE_FIREBASE_APP_ID`
   - `VITE_FIREBASE_FIRESTORE_DATABASE_ID`
4. Deploy! Every subsequent push to `main` on GitHub automatically rebuilds and deploys the site on Netlify.
5. In **Firebase Console -> Authentication -> Settings -> Authorized domains**, add your Netlify domain (`<your-site>.netlify.app` or custom domain) so Google Sign-In works in `#admin`.

## 3. Firebase Rules Setup

Deploy both `firestore.rules` and `storage.rules` to your existing Firebase project:

```bash
firebase deploy --only firestore:rules,storage
```

> **Note**: If Firebase Storage CORS blocks browser uploads from your Netlify domain, configure CORS on your Storage bucket via Google Cloud CLI (`gsutil cors set cors.json gs://<your-storage-bucket>`) allowing `GET`, `POST`, `PUT`, `DELETE` from your Netlify origin.
