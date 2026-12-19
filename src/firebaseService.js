import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  initializeFirestore,
  onSnapshot,
  persistentLocalCache,
  persistentMultipleTabManager,
  query,
  where,
  writeBatch,
} from 'firebase/firestore';
import { firebaseConfig, isFirebaseConfigured } from './firebaseConfig.js';

let firebaseApp;
let firebaseAuth;
let firestore;

export function hasFirebaseConfig() {
  return isFirebaseConfigured();
}

const DRIVE_APPDATA_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

export function initializeFirebase() {
  if (!hasFirebaseConfig()) return null;
  if (firebaseApp) return { app: firebaseApp, auth: firebaseAuth, db: firestore };

  firebaseApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
  if (Capacitor.isNativePlatform()) {
    try {
      firebaseAuth = initializeAuth(firebaseApp, { persistence: indexedDBLocalPersistence });
    } catch (error) {
      if (error?.code !== 'auth/already-initialized') throw error;
      firebaseAuth = getAuth(firebaseApp);
    }
  } else {
    firebaseAuth = getAuth(firebaseApp);
  }

  firestore = initializeFirestore(firebaseApp, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
  return { app: firebaseApp, auth: firebaseAuth, db: firestore };
}

export function observeAuth(callback, onError) {
  const services = initializeFirebase();
  if (!services) return () => {};
  return onAuthStateChanged(services.auth, callback, onError);
}

export async function signInWithGoogle() {
  const services = initializeFirebase();
  if (!services) throw new Error('Firebase setup is incomplete.');

  if (Capacitor.isNativePlatform()) {
    const nativeResult = await FirebaseAuthentication.signInWithGoogle();
    const idToken = nativeResult.credential?.idToken;
    if (!idToken) throw new Error('Google sign-in did not return an ID token.');
    const credential = GoogleAuthProvider.credential(idToken);
    const result = await signInWithCredential(services.auth, credential);
    return result.user;
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const result = await signInWithPopup(services.auth, provider);
  return result.user;
}

export async function requestDriveAuthorization(expectedUid) {
  const services = initializeFirebase();
  if (!services) throw new Error('Firebase setup is incomplete.');

  if (Capacitor.isNativePlatform()) {
    const nativeResult = await FirebaseAuthentication.signInWithGoogle({ scopes: [DRIVE_APPDATA_SCOPE] });
    const idToken = nativeResult.credential?.idToken;
    const accessToken = nativeResult.credential?.accessToken;
    if (!idToken || !accessToken) throw new Error('Google Drive access was not granted. Images remain on this device.');
    if (expectedUid && nativeResult.user?.uid && nativeResult.user.uid !== expectedUid) {
      try { await FirebaseAuthentication.signOut(); } catch (_) {}
      throw new Error('Choose the same Google account used for this journal.');
    }
    const result = await signInWithCredential(services.auth, GoogleAuthProvider.credential(idToken, accessToken));
    if (expectedUid && result.user.uid !== expectedUid) {
      await signOut(services.auth);
      throw new Error('Choose the same Google account used for this journal.');
    }
    return { user: result.user, accessToken };
  }

  const provider = new GoogleAuthProvider();
  provider.addScope(DRIVE_APPDATA_SCOPE);
  provider.setCustomParameters({ prompt: 'consent select_account' });
  const result = await signInWithPopup(services.auth, provider);
  const accessToken = GoogleAuthProvider.credentialFromResult(result)?.accessToken;
  if (expectedUid && result.user.uid !== expectedUid) {
    await signOut(services.auth);
    throw new Error('Choose the same Google account used for this journal.');
  }
  if (!accessToken) throw new Error('Google Drive access was not granted. Images remain on this device.');
  return { user: result.user, accessToken };
}

export async function signOutEverywhere() {
  const services = initializeFirebase();
  if (!services) return;
  if (Capacitor.isNativePlatform()) {
    try { await FirebaseAuthentication.signOut(); } catch (_) { /* JS auth still needs to sign out. */ }
  }
  await signOut(services.auth);
}

const userCollection = (db, uid, name) => collection(db, 'users', uid, name);
const userDoc = (db, uid, name, id) => doc(db, 'users', uid, name, id);
const metaDoc = (db, uid, name) => doc(db, 'users', uid, 'meta', name);
const recordsFrom = snapshot => snapshot.docs.map(item => ({ id: item.id, ...item.data() }));

export async function fetchUserChanges(db, uid, since = 0) {
  const types = ['trades', 'notes', 'dayNotes'];
  const snapshots = await Promise.all(types.map(name =>
    getDocsFromServer(query(userCollection(db, uid, name), where('updatedAt', '>', since))),
  ));
  const tombstones = await getDocsFromServer(query(
    userCollection(db, uid, 'tombstones'), where('deletedAt', '>', since),
  ));
  const [tags, settings] = await Promise.all([
    getDocFromServer(metaDoc(db, uid, 'tags')),
    getDocFromServer(metaDoc(db, uid, 'settings')),
  ]);
  return {
    trades: recordsFrom(snapshots[0]),
    notes: recordsFrom(snapshots[1]),
    dayNotes: recordsFrom(snapshots[2]),
    tombstones: recordsFrom(tombstones),
    tags: tags.exists() ? tags.data() : null,
    settings: settings.exists() ? settings.data() : null,
  };
}

export function watchUserChanges(db, uid, since, onChange, onError) {
  const cutoff = Math.max(0, since - 60000);
  const unsubscribers = [];
  for (const name of ['trades', 'notes', 'dayNotes']) {
    const ref = query(userCollection(db, uid, name), where('updatedAt', '>', cutoff));
    unsubscribers.push(onSnapshot(ref, snapshot => {
      snapshot.docChanges().forEach(change => onChange({
        kind: name,
        id: change.doc.id,
        removed: change.type === 'removed',
        data: change.type === 'removed' ? null : change.doc.data(),
      }));
    }, onError));
  }
  const tombstoneQuery = query(userCollection(db, uid, 'tombstones'), where('deletedAt', '>', cutoff));
  unsubscribers.push(onSnapshot(tombstoneQuery, snapshot => {
    snapshot.docChanges().forEach(change => onChange({
      kind: 'tombstones',
      id: change.doc.id,
      removed: change.type === 'removed',
      data: change.type === 'removed' ? null : change.doc.data(),
    }));
  }, onError));
  for (const name of ['tags', 'settings']) {
    unsubscribers.push(onSnapshot(metaDoc(db, uid, name), snapshot => onChange({
      kind: name,
      id: name,
      removed: !snapshot.exists(),
      data: snapshot.exists() ? snapshot.data() : null,
    }), onError));
  }
  return () => unsubscribers.splice(0).forEach(unsubscribe => unsubscribe());
}

export async function commitSyncOperation(db, uid, operation) {
  const batch = writeBatch(db);
  switch (operation.kind) {
    case 'trade':
      batch.set(userDoc(db, uid, 'trades', operation.id), operation.data);
      break;
    case 'deleteTrade':
      batch.delete(userDoc(db, uid, 'trades', operation.id));
      batch.set(userDoc(db, uid, 'tombstones', operation.id), { entityType: 'trade', recordId: operation.id, deletedAt: operation.deletedAt });
      break;
    case 'restoreTrade':
      batch.delete(userDoc(db, uid, 'tombstones', operation.id));
      batch.set(userDoc(db, uid, 'trades', operation.id), operation.data);
      break;
    case 'note':
      batch.delete(userDoc(db, uid, 'tombstones', `note:${operation.id}`));
      batch.set(userDoc(db, uid, 'notes', operation.id), operation.data);
      break;
    case 'deleteNote':
      batch.delete(userDoc(db, uid, 'notes', operation.id));
      batch.set(userDoc(db, uid, 'tombstones', `note:${operation.id}`), {
        entityType: 'note', recordId: operation.id, deletedAt: Number(operation.deletedAt) || Date.now(),
      });
      break;
    case 'dayNote':
      batch.delete(userDoc(db, uid, 'tombstones', `dayNote:${operation.id}`));
      batch.set(userDoc(db, uid, 'dayNotes', operation.id), operation.data);
      break;
    case 'deleteDayNote':
      batch.delete(userDoc(db, uid, 'dayNotes', operation.id));
      batch.set(userDoc(db, uid, 'tombstones', `dayNote:${operation.id}`), {
        entityType: 'dayNote', recordId: operation.id, deletedAt: Number(operation.deletedAt) || Date.now(),
      });
      break;
    case 'tags':
      batch.set(metaDoc(db, uid, 'tags'), operation.data);
      break;
    case 'settings':
      batch.set(metaDoc(db, uid, 'settings'), operation.data);
      break;
    default:
      throw new Error(`Unknown sync operation: ${operation.kind}`);
  }
  await batch.commit();
}

export async function deleteAllUserCloudData(db, uid) {
  const collections = ['trades', 'tombstones', 'notes', 'dayNotes'];
  const snapshots = await Promise.all(collections.map(name => getDocsFromServer(userCollection(db, uid, name))));
  const refs = snapshots.flatMap(snapshot => snapshot.docs.map(item => item.ref));
  refs.push(metaDoc(db, uid, 'tags'), metaDoc(db, uid, 'settings'));
  for (let start = 0; start < refs.length; start += 450) {
    const batch = writeBatch(db);
    refs.slice(start, start + 450).forEach(ref => batch.delete(ref));
    await batch.commit();
  }
}
