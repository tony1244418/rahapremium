#!/usr/bin/env node
/**
 * Seeds the 3 initial Cloudflare R2 movies (Movie Zilizotafsiriwa) into
 * the `rahapremiumweb` Firestore `movies` collection using Firebase Admin SDK.
 *
 * Prerequisites:
 *   1. Download a Service Account JSON key from Firebase Console:
 *      https://console.firebase.google.com/project/rahapremiumweb/settings/serviceaccounts/adminsdk
 *   2. Save it as `./serviceAccountKey.json` (gitignored) OR set GOOGLE_APPLICATION_CREDENTIALS.
 *   3. Run: node scripts/seed-r2-movies.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const serviceAccountPath =
  process.env.GOOGLE_APPLICATION_CREDENTIALS ||
  path.resolve(process.cwd(), 'serviceAccountKey.json');

if (!fs.existsSync(serviceAccountPath)) {
  console.error(
    `Missing Firebase Admin service account key at: ${serviceAccountPath}\n` +
      `Download it from:\n` +
      `  https://console.firebase.google.com/project/rahapremiumweb/settings/serviceaccounts/adminsdk\n` +
      `Save it as ./serviceAccountKey.json (already gitignored) and re-run this script.`
  );
  process.exit(1);
}

const serviceAccount = JSON.parse(fs.readFileSync(serviceAccountPath, 'utf-8'));

initializeApp({
  credential: cert(serviceAccount),
  projectId: serviceAccount.project_id || 'rahapremiumweb',
});

const db = getFirestore();
const now = new Date().toISOString();

const R2_MOVIES = [
  {
    id: 'r2-home-alone-dj-mack',
    title: 'Home Alone (DJ Mack)',
    description:
      'Filamu maarufu ya vichekesho na familia ya Home Alone iliyotafsiriwa kwa Kiswahili na DJ Mack.',
    video_url:
      'https://pub-ae2e212571664070abdfb4224c3b1d43.r2.dev/movies/zilizotafsiriwa/home-alone-dj-mack.mp4',
    download_url:
      'https://rahapremium-r2-uploader.rahapremium-media.workers.dev/download/movies/zilizotafsiriwa/home-alone-dj-mack.mp4',
    google_drive_url: '',
    thumbnail_url:
      'https://pub-ae2e212571664070abdfb4224c3b1d43.r2.dev/thumbnails/home-alone-dj-mack.jpg',
    duration: 103,
    release_date: '1990-11-16T00:00:00.000Z',
    genre: ['Comedy', 'Family'],
    language: 'sw',
    quality: ['HD'],
    required_packages: [],
    views: 0,
    is_active: true,
    is_adult: false,
    adult_category: null,
    rating: 4.8,
    cast_list: ['Macaulay Culkin', 'Joe Pesci', 'Daniel Stern'],
    director: 'Chris Columbus (Tafsiri: DJ Mack)',
    search_keywords: ['home alone', 'dj mack', 'zilizotafsiriwa', 'comedy', 'family', 'swahili'],
    content_purchase_enabled: false,
    content_price: 0,
    content_price_days: 30,
    content_purchase_packages: [],
    video_embed_code: '',
    created_at: now,
    updated_at: now,
  },
  {
    id: 'r2-mickeys-home-alone-2026-dj-killer',
    title: "Mickey's Home Alone (2026) [Katuni] - Dj Killer",
    description:
      "Katuni ya kuchekesha ya Mickey's Home Alone (2026) iliyotafsiriwa kwa Kiswahili na Dj Killer.",
    video_url:
      'https://pub-ae2e212571664070abdfb4224c3b1d43.r2.dev/movies/zilizotafsiriwa/mickeys-home-alone-2026-dj-killer.mp4',
    download_url:
      'https://rahapremium-r2-uploader.rahapremium-media.workers.dev/download/movies/zilizotafsiriwa/mickeys-home-alone-2026-dj-killer.mp4',
    google_drive_url: '',
    thumbnail_url:
      'https://pub-ae2e212571664070abdfb4224c3b1d43.r2.dev/thumbnails/mickeys-home-alone-2026-dj-killer.jpg',
    duration: 30,
    release_date: '2026-01-01T00:00:00.000Z',
    genre: ['Animation', 'Comedy', 'Family'],
    language: 'sw',
    quality: ['HD'],
    required_packages: [],
    views: 0,
    is_active: true,
    is_adult: false,
    adult_category: null,
    rating: 4.6,
    cast_list: ['Mickey Mouse'],
    director: 'Tafsiri: Dj Killer',
    search_keywords: ['mickey', 'home alone', 'katuni', 'dj killer', 'animation', 'zilizotafsiriwa', 'swahili'],
    content_purchase_enabled: false,
    content_price: 0,
    content_price_days: 30,
    content_purchase_packages: [],
    video_embed_code: '',
    created_at: now,
    updated_at: now,
  },
  {
    id: 'r2-babys-day-out-1994-nzalax',
    title: "Baby's Day Out (1994) - Nzalax",
    description:
      "Filamu ya vichekesho ya Baby's Day Out (1994) iliyotafsiriwa kwa Kiswahili.",
    video_url:
      'https://pub-ae2e212571664070abdfb4224c3b1d43.r2.dev/movies/zilizotafsiriwa/babys-day-out-1994-nzalax.mp4',
    download_url:
      'https://rahapremium-r2-uploader.rahapremium-media.workers.dev/download/movies/zilizotafsiriwa/babys-day-out-1994-nzalax.mp4',
    google_drive_url: '',
    thumbnail_url:
      'https://pub-ae2e212571664070abdfb4224c3b1d43.r2.dev/thumbnails/babys-day-out-1994-nzalax.jpg',
    duration: 96,
    release_date: '1994-07-01T00:00:00.000Z',
    genre: ['Comedy', 'Family', 'Adventure'],
    language: 'sw',
    quality: ['SD'],
    required_packages: [],
    views: 0,
    is_active: true,
    is_adult: false,
    adult_category: null,
    rating: 4.7,
    cast_list: ['Joe Mantegna', 'Lara Flynn Boyle', 'Joe Pantoliano'],
    director: 'Patrick Read Johnson (Tafsiri: Nzalax)',
    search_keywords: ['babys day out', 'baby day out', '1994', 'nzalax', 'comedy', 'zilizotafsiriwa', 'swahili'],
    content_purchase_enabled: false,
    content_price: 0,
    content_price_days: 30,
    content_purchase_packages: [],
    video_embed_code: '',
    created_at: now,
    updated_at: now,
  },
];

async function run() {
  for (const movie of R2_MOVIES) {
    await db.collection('movies').doc(movie.id).set(movie, { merge: true });
    console.log(`Seeded movie: ${movie.title} (${movie.id})`);
  }
  console.log('\nAll 3 R2 movies seeded successfully to Firestore.');
}

run().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
