<?php
/* =====================================================================
 * Short-lived memory of "may this sign-in do that?" answers.
 *
 * Every PDF opened or saved through employee-file.php and
 * eta-invoice-file.php used to ask Supabase is_admin() / can_open_page()
 * first -- and "Save PDFs to server" on ETA Invoices asks once per
 * invoice. The answer for one access token does not change from one
 * second to the next, so it is kept here for up to five minutes (never
 * past the token's own expiry) and reused.
 *
 * What is kept: a hash of the token and a yes/no. Never the token.
 * Where: <home>/ienergy-access-cache/, above the web root, readable by
 * the account alone. A role taken away in Settings takes effect on file
 * access within five minutes; the database itself still checks every
 * read and write made with the token.
 *
 * Included by the API scripts only; refused by URL in .htaccess.
 * ===================================================================== */

declare(strict_types=1);

const ACCESS_CACHE_FOLDER = 'ienergy-access-cache';
const ACCESS_CACHE_SECONDS = 300;

/** Seconds until the token expires, from its own exp claim (0 if unreadable). */
function access_token_seconds_left(string $jwt): int {
    $parts = explode('.', $jwt);
    if (count($parts) !== 3) return 0;
    $json = base64_decode(strtr($parts[1], '-_', '+/') . str_repeat('=', (4 - strlen($parts[1]) % 4) % 4), true);
    $claims = $json === false ? null : json_decode($json, true);
    $exp = is_array($claims) ? (int)($claims['exp'] ?? 0) : 0;
    return max(0, $exp - time());
}

function access_cache_dir(): string {
    $root = rtrim((string)($_SERVER['DOCUMENT_ROOT'] ?? ''), '/');
    if ($root === '') return '';
    $dir = dirname($root) . '/' . ACCESS_CACHE_FOLDER;
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) return '';
    return $dir;
}

/**
 * The cached answer to $question for this token, or ask() for it.
 * ask() returns [httpStatus, answer]; only a 200 answer is kept.
 * Returns the same [status, answer] pair.
 */
function access_cached(string $jwt, string $question, callable $ask): array {
    $dir = access_cache_dir();
    $ttl = min(ACCESS_CACHE_SECONDS, access_token_seconds_left($jwt));
    $file = $dir === '' ? '' : $dir . '/' . hash('sha256', $jwt . '|' . $question) . '.json';

    if ($file !== '' && $ttl > 0 && is_file($file)) {
        $hit = json_decode((string)@file_get_contents($file), true);
        if (is_array($hit) && isset($hit['until']) && (int)$hit['until'] > time() && array_key_exists('answer', $hit)) {
            return [200, $hit['answer']];
        }
    }

    [$status, $answer] = $ask();
    if ($status === 200 && $file !== '' && $ttl > 0) {
        $tmp = $file . '.' . bin2hex(random_bytes(4));
        if (@file_put_contents($tmp, json_encode(['until' => time() + $ttl, 'answer' => $answer])) !== false) {
            @chmod($tmp, 0600);
            @rename($tmp, $file);
        }
        // Now and then, sweep answers that have run out.
        if (random_int(1, 50) === 1) {
            foreach ((array)@glob($dir . '/*.json') as $old) {
                if (is_string($old) && @filemtime($old) < time() - 3600) @unlink($old);
            }
        }
    }
    return [$status, $answer];
}
