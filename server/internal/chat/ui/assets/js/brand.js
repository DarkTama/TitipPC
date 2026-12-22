// The product brand, kept in one place for the chat app. The manifest repeats the
// name and the icons because JSON cannot import this file; manifest.test.mjs
// fails if the two disagree. Icons come from branding/dist (the badge is the
// symbol as one white shape: Android keeps only its alpha).

export const BRAND = Object.freeze({
  appName: 'TitipPC',
  fullName: 'TitipPC',
  iconBase: '/v/assets/chat/icons/',
  icon192: '/v/assets/chat/icons/titippc-192.png',
  icon512: '/v/assets/chat/icons/titippc-512.png',
  iconMaskable: '/v/assets/chat/icons/titippc-maskable-512.png',
  appleTouchIcon: '/v/assets/chat/icons/titippc-apple-180.png',
  badge: '/v/assets/chat/icons/titippc-badge-96.png',
  themeColor: '#12141F', // --ink-950, the dark default
});
