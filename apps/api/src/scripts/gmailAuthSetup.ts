import http from 'node:http';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const REDIRECT_URI = 'http://127.0.0.1:4545/callback';
const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';

async function main() {
  const rl = readline.createInterface({ input, output });
  try {
    const clientId = (process.env.GMAIL_CLIENT_ID || (await rl.question('Enter GMAIL_CLIENT_ID: '))).trim();
    const clientSecret = (process.env.GMAIL_CLIENT_SECRET || (await rl.question('Enter GMAIL_CLIENT_SECRET: '))).trim();
    if (!clientId || !clientSecret) {
      console.error('Both GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET are required.');
      process.exitCode = 1;
      return;
    }

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', GMAIL_SEND_SCOPE);
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');

    console.log('\n1. Ensure this Redirect URI is added in Google Cloud Console for your Gmail OAuth client:');
    console.log(`   ${REDIRECT_URI}`);
    console.log('\n2. Open this URL in your browser and sign in with your sender Gmail account:\n');
    console.log(`   ${authUrl.toString()}\n`);

    const code = await new Promise<string>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const reqUrl = new URL(req.url ?? '/', REDIRECT_URI);
        if (reqUrl.pathname !== '/callback') {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const err = reqUrl.searchParams.get('error');
        const authCode = reqUrl.searchParams.get('code');
        if (err || !authCode) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>Authorization failed</h2><p>Close this tab and check the terminal.</p>');
          server.close();
          reject(new Error(err || 'Missing authorization code'));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h2>Gmail API Authorized</h2><p>Return to your terminal to copy GMAIL_REFRESH_TOKEN.</p>');
        server.close();
        resolve(authCode);
      });
      server.listen(4545, '127.0.0.1');
    });

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: REDIRECT_URI,
        grant_type: 'authorization_code',
      }).toString(),
    });
    const payload = (await tokenRes.json()) as { refresh_token?: string; error?: string; error_description?: string };
    if (!tokenRes.ok || !payload.refresh_token) {
      console.error('Failed to obtain refresh token:', payload.error_description || payload.error || tokenRes.status);
      process.exitCode = 1;
      return;
    }

    console.log('\nSuccess! Add these to Vercel Environment Variables:\n');
    console.log(`EMAIL_PROVIDER=gmail`);
    console.log(`GMAIL_CLIENT_ID=${clientId}`);
    console.log(`GMAIL_CLIENT_SECRET=<your-client-secret>`);
    console.log(`GMAIL_REFRESH_TOKEN=${payload.refresh_token}`);
    console.log(`GMAIL_SENDER_EMAIL=<your-sender-gmail@gmail.com>`);
  } finally {
    rl.close();
  }
}

void main();
