// Kept out of deps.js so it stays lazy. Only the share sheet needs it, and
// most sessions never open it. Pantry folds QRCode into its main bundle;
// Recipes does not, and check-app pins that it is never imported statically.
export { default } from 'qrcode';
