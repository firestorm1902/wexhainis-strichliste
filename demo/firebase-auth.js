/* Übungsmodus: Anmeldung ist vorgegeben (kein echtes Konto, keine Verbindung zu Firebase). */
const role = String(window.__DEMO || 'member');
const adminLike = /^(admin|adminbus|lager|kasse)$/.test(role);
const user = { uid: adminLike ? 'DEMO_ADM' : 'DEMO_ME', email: 'du@uebung.example', isAnonymous: false };
window.__mockUid = user.uid;
const cbs = [];
const AUTH = { get currentUser() { return user; } };
export function getAuth() { return AUTH; }
export function onAuthStateChanged(a, cb) { cbs.push(cb); setTimeout(() => cb(user), 0); return () => {}; }
export async function createUserWithEmailAndPassword() { throw { code: 'auth/operation-not-allowed' }; }
export async function signInWithEmailAndPassword() { return { user }; }
export async function sendPasswordResetEmail() {}
export async function signOut() { document.dispatchEvent(new CustomEvent('demo-exit')); }
export const EmailAuthProvider = { credential: (email, pw) => ({ email, pw }) };
export async function reauthenticateWithCredential() {}
export async function updatePassword() {}
