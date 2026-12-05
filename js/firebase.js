import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { getDatabase } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';

export const firebaseConfig = {
  apiKey: 'AIzaSyBVo2hdBiFal2AKZU0WiSJEwoNoMSERjys',
  authDomain: 'taxi-alhassan.firebaseapp.com',
  databaseURL: 'https://taxi-alhassan-default-rtdb.europe-west1.firebasedatabase.app/',
  projectId: 'taxi-alhassan',
  storageBucket: 'taxi-alhassan.firebasestorage.app',
  messagingSenderId: '940773212878',
  appId: '1:940773212878:web:24ecba080eb04033bc069f'
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getDatabase(app);
