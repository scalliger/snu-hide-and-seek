// ─── Firebase setup ───────────────────────────────────────────────
// Paste the config object from Firebase console → Project settings →
// Your apps → Web app. Leave it as null to run in local/practice mode only.
export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyDtz-6hngOu0pbo5yBJY45Eggf4nVcw2oA',
  authDomain: 'snu-hide-and-seek.firebaseapp.com',
  databaseURL: 'https://snu-hide-and-seek-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'snu-hide-and-seek',
  storageBucket: 'snu-hide-and-seek.firebasestorage.app',
  messagingSenderId: '869644813561',
  appId: '1:869644813561:web:8c9b3fb7638b4e059c8e28',
};

// 'anonymous' = anyone with the link can play (just pick a name).
// 'google'    = players must sign in with a Google account on the domain below.
export const AUTH_MODE = 'anonymous';
export const ALLOWED_EMAIL_DOMAIN = 'snu.edu.in';

// Firebase JS SDK version loaded from Google's CDN.
export const FIREBASE_SDK = '10.12.2';

// The credit line on the home page and the review wall: "Made by …".
// To reveal yourself later, change it to your name, e.g. 'Your Name'.
export const MADE_BY = 'an SNU student';
