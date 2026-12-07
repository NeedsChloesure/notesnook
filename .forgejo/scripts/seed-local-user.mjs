/*
This file is part of the Notesnook project (https://notesnook.com/)

Copyright (C) 2023 Streetwriters (Private) Limited

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { appendFileSync } from "node:fs";

// Seeds the account packages/core/__e2e__/utils.js logs in with on a
// throwaway self-hosted stack, mirroring what the client does on signup
// followed by switching 2FA to an authenticator app:
//   authenticateEmail -> authenticateMultiFactorCode(..., "app") -> authenticatePassword
//
// Writes USER_EMAIL/USER_PASSWORD/USER_HASHED_PASSWORD/USER_TOTP_SECRET to
// $GITHUB_ENV for the test step.
const repo_root = join(dirname(new URL(import.meta.url).pathname), "../..");
const requireSodium = createRequire(
  join(repo_root, "packages/sodium/package.json")
);
const sodium = requireSodium("libsodium-wrappers-sumo");
// otplib is a dev dependency of @notesnook/core, installed by the job to run it
const { authenticator } = createRequire(
  join(repo_root, "packages/core/package.json")
)("otplib");
const generateTotp = (secret) => authenticator.generate(secret);

const API = process.env.NN_API_HOST || "http://localhost:5264";
const AUTH = process.env.NN_AUTH_HOST || "http://localhost:8264";
const EMAIL = process.env.SEED_EMAIL || "ci-notesnook-tests@example.com";
const APP_SALT = "oVzKtazBo7d8sb7TBvY9jw"; // same constant the client uses

async function hashPassword(password, email) {
  await sodium.ready;
  const salt = sodium.crypto_generichash(
    sodium.crypto_pwhash_SALTBYTES,
    APP_SALT + email
  );
  return sodium.crypto_pwhash(
    32,
    password,
    salt,
    3,
    1024 * 1024 * 64,
    sodium.crypto_pwhash_ALG_ARGON2ID13,
    "base64"
  );
}

async function form(url, fields, token, method = "POST") {
  const res = await fetch(url, {
    method,
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: new URLSearchParams(
      Object.entries(fields).filter(([, value]) => value !== undefined)
    ).toString()
  });
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

async function grant(fields, token) {
  const res = await fetch(`${AUTH}/connect/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: new URLSearchParams(fields).toString()
  });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

async function login(email, hashedPassword, totpSecret) {
  const emailGrant = await grant({
    email,
    grant_type: "email",
    client_id: "notesnook"
  });
  if (emailGrant.status !== 200)
    throw new Error(`email grant failed: ${JSON.stringify(emailGrant.body)}`);

  const mfaGrant = await grant(
    {
      grant_type: "mfa",
      client_id: "notesnook",
      "mfa:code": generateTotp(totpSecret),
      "mfa:method": "app"
    },
    emailGrant.body.access_token
  );
  if (mfaGrant.status !== 200)
    throw new Error(`mfa grant failed: ${JSON.stringify(mfaGrant.body)}`);

  const passwordGrant = await grant(
    {
      grant_type: "mfa_password",
      client_id: "notesnook",
      scope: "notesnook.sync offline_access IdentityServerApi",
      password: hashedPassword
    },
    mfaGrant.body.access_token
  );
  if (passwordGrant.status !== 200)
    throw new Error(
      `password grant failed: ${JSON.stringify(passwordGrant.body)}`
    );

  return passwordGrant.body;
}

async function main() {
  const password = randomBytes(18).toString("base64url");
  const hashedPassword = await hashPassword(password, EMAIL);

  // creates the identity user and its sync settings; the published sync image
  // answers this endpoint with an empty body, so success is verified by logging
  // in below instead of by the response.
  const signup = await form(`${API}/users`, {
    email: EMAIL,
    password: hashedPassword,
    client_id: "notesnook"
  });
  if (signup.status !== 200)
    throw new Error(`signup failed: ${JSON.stringify(signup.body)}`);
  console.log(`signed up ${EMAIL}`);

  // the password grant predates email+2FA sign-in and is only used here to get
  // a token for enabling 2FA with an authenticator app.
  const passwordGrant = await grant({
    grant_type: "password",
    client_id: "notesnook",
    username: EMAIL,
    password: hashedPassword
  });
  if (passwordGrant.status !== 200)
    throw new Error(
      `password grant failed: ${JSON.stringify(passwordGrant.body)}`
    );

  const setup = await form(
    `${AUTH}/mfa`,
    { type: "app" },
    passwordGrant.body.access_token
  );
  if (setup.status !== 200 || !setup.body?.sharedKey)
    throw new Error(`mfa setup failed: ${JSON.stringify(setup.body)}`);

  const totpSecret = setup.body.sharedKey.replace(/\s+/g, "");
  const enable = await form(
    `${AUTH}/mfa`,
    {
      type: "app",
      code: generateTotp(totpSecret),
      isFallback: false
    },
    passwordGrant.body.access_token,
    "PATCH"
  );
  if (enable.status !== 200)
    throw new Error(`mfa enable failed: ${JSON.stringify(enable.body)}`);

  await login(EMAIL, hashedPassword, totpSecret);
  console.log("verified the client login flow (email -> mfa -> password)");

  const variables = {
    USER_EMAIL: EMAIL,
    USER_PASSWORD: password,
    USER_HASHED_PASSWORD: hashedPassword,
    USER_TOTP_SECRET: totpSecret
  };
  const target = process.env.GITHUB_ENV;
  if (target)
    appendFileSync(
      target,
      Object.entries(variables)
        .map(([key, value]) => `${key}=${value}\n`)
        .join("")
    );
  console.log("exported the test credentials for the next steps");
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
