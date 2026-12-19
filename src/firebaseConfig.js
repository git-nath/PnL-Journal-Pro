// Paste the values from Firebase Console → Project settings → Your apps → Web app.
// Client config is public by design; Firestore Security Rules protect journal data.
export const firebaseConfig = {
  apiKey: 'PASTE_API_KEY_HERE',
  authDomain: 'PASTE_PROJECT_ID_HERE.firebaseapp.com',
  projectId: 'PASTE_PROJECT_ID_HERE',
  storageBucket: 'PASTE_STORAGE_BUCKET_HERE',
  messagingSenderId: 'PASTE_MESSAGING_SENDER_ID_HERE',
  appId: 'PASTE_WEB_APP_ID_HERE',
};

export function isFirebaseConfigured() {
  return Object.values(firebaseConfig).every(value =>
    typeof value === 'string' && value.length > 0 && !value.startsWith('PASTE_'),
  );
}
