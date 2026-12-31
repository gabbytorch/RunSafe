import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";

// You can grab these exact configuration values from your Project Settings in the Firebase Console
const firebaseConfig = {
  apiKey: "YOUR_API_KEY",
  authDomain: "runsafe-g419.firebaseapp.com",
  projectId: "runsafe-g419",
  storageBucket: "runsafe-g419.firebasestorage.app",
  messagingSenderId: "324845925620",
  appId: "YOUR_APP_ID"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Initialize Firebase Authentication and export it
export const auth = getAuth(app);
