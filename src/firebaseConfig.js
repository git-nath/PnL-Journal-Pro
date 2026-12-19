// PnL Pro Firebase web app config. This client-side config is public by design;
// Firestore Security Rules enforce access to each user's journal.
export const firebaseConfig = {
  apiKey: 'AIzaSyD7gNybrAWNg3f39LKOotw79jx_jroU3Oc',
  authDomain: 'pnl-journal-pro-86d49.firebaseapp.com',
  projectId: 'pnl-journal-pro-86d49',
  storageBucket: 'pnl-journal-pro-86d49.firebasestorage.app',
  messagingSenderId: '116682556782',
  appId: '1:116682556782:web:daa916aaf78dbbe7ea2d7f',
};

export function isFirebaseConfigured() {
  return Object.values(firebaseConfig).every(value =>
    typeof value === 'string' && value.length > 0 && !value.startsWith('PASTE_'),
  );
}
