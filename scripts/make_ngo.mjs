/**
 * Grants (or revokes) the ngo label.
 *
 *   cd scripts && node make_ngo.mjs partner@example.com
 *   cd scripts && node make_ngo.mjs partner@example.com --revoke
 *
 * The label is how every /ngo/ route decides who may answer planting
 * requests. Like `admin` it can only be set with the server key, so it is not
 * something an account can give itself from the app. Existing labels are
 * preserved.
 *
 * Deliberately a separate label from `admin` rather than a tier of it: NGO
 * staff arrange plantings and nothing else. They cannot reach /admin/, so they
 * cannot approve a check-in, move a credit or suspend a member.
 */
import { config } from 'dotenv';
config({ path: new URL('../.env', import.meta.url).pathname });

import { Client, Query, Users } from 'node-appwrite';

const email = (process.argv[2] || '').trim().toLowerCase();
const revoke = process.argv.includes('--revoke');

if (!email || email.startsWith('--')) {
  console.error('Usage: node make_ngo.mjs <email> [--revoke]');
  process.exit(1);
}

const client = new Client()
  .setEndpoint(process.env.APPWRITE_ENDPOINT)
  .setProject(process.env.APPWRITE_PROJECT_ID)
  .setKey(process.env.APPWRITE_API_KEY);
const users = new Users(client);

const found = await users.list([Query.equal('email', email), Query.limit(1)]);
const user = found.users[0];

if (!user) {
  console.error(
    `No Appwrite account exists for ${email}.\n` +
      'Have the partner sign up with that address in the Dhara app first (or ' +
      'create it in the console under Auth), then run this again.',
  );
  process.exit(2);
}

const labels = new Set(user.labels ?? []);
if (revoke) labels.delete('ngo');
else labels.add('ngo');

await users.updateLabels(user.$id, [...labels]);
console.log(
  `${revoke ? 'Removed ngo from' : 'Granted ngo to'} ${user.email} ` +
    `(labels now: ${[...labels].join(', ') || 'none'})`,
);
