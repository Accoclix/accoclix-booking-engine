<?php
// A webhook receiver for Accoclix booking events. PHP 7.4 or newer, no packages.
//
// Put the file where the web server runs PHP, set ACCOCLIX_WEBHOOK_SECRET to the whsec_… secret the PMS shows,
// and have the hotel enter this file's https address in the PMS (Settings → Reservations & guests → Booking engine →
// Advanced → Webhook). "Send a test" there sends a ping.

function accoclix_verify(string $raw, string $header, string $secret, int $tolerance = 300): bool
{
    $parts = [];
    foreach (explode(',', $header) as $part) {
        $kv = explode('=', trim($part), 2);
        if (count($kv) === 2) {
            $parts[$kv[0]] = $kv[1];
        }
    }
    $t = (int) ($parts['t'] ?? 0);
    if ($t === 0 || abs(time() - $t) > $tolerance) {
        return false;
    }
    $expected = hash_hmac('sha256', $t . '.' . $raw, $secret);
    return hash_equals($expected, $parts['v1'] ?? '');
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    exit;
}

$secret = getenv('ACCOCLIX_WEBHOOK_SECRET') ?: '';
$raw = file_get_contents('php://input'); // the bytes as received: never re-serialised JSON
if ($secret === '' || !accoclix_verify($raw, $_SERVER['HTTP_X_ACCOCLIX_SIGNATURE'] ?? '', $secret)) {
    http_response_code(400);
    exit('bad signature');
}
$event = json_decode($raw, true);
if (!is_array($event) || empty($event['id'])) {
    http_response_code(400);
    exit('bad json');
}

// Events can arrive more than once: skip an id already handled. Keep the ids in your database; a file is enough
// for this example.
$seenFile = sys_get_temp_dir() . '/accoclix-webhook-seen.txt';
$seen = is_file($seenFile) ? file($seenFile, FILE_IGNORE_NEW_LINES) : [];
if (in_array($event['id'], $seen, true)) {
    http_response_code(204);
    exit;
}
file_put_contents($seenFile, $event['id'] . "\n", FILE_APPEND | LOCK_EX);

$b = $event['booking'] ?? null;
switch ($event['type']) {
    case 'ping':
        error_log('Accoclix: ping, the webhook works');
        break;
    case 'booking.created':   // status confirmed, pending or awaiting_payment
    case 'booking.paid':
    case 'booking.confirmed':
    case 'booking.cancelled':
    case 'booking.expired':
        // Trust $b['status'] for the current state: events can come out of order. The guest is never named;
        // email_sha256 and phone_sha256 are for ad platforms' hashed conversions.
        error_log(sprintf('Accoclix %s: %s is %s, %.2f %s', $event['type'], $b['confirmation_code'], $b['status'],
            $b['total'], $b['currency']));
        break;
    default:
        // new event types may come: answer 2xx anyway
        break;
}

// Answer within 10 seconds. Slow work (emails, ad platforms) belongs in a queue.
http_response_code(204);
