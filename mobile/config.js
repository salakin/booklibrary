// Single place to point the app at your backend.
// Set EXPO_PUBLIC_API_BASE_URL when starting Expo to use another backend
// (e.g. a local API: EXPO_PUBLIC_API_BASE_URL=http://192.168.0.114:8000);
// builds without it use the live Render API.
export const API_BASE_URL =
  process.env.EXPO_PUBLIC_API_BASE_URL || 'https://booklibrary-api-5sxd.onrender.com';
