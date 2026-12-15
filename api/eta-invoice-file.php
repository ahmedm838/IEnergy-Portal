<?php
/* =====================================================================
 * ETA invoice PDFs, kept on the cPanel server.
 *
 * Used by the ETA Invoices page. Each invoice's printout is fetched from
 * the Tax Authority once and kept here, like the employee files, so it
 * opens at once afterwards and stays even if ETA is slow or down.
 *
 *   POST ?uuid=<ETA document id>   save it: this script asks the
 *                                  eta-invoices edge function for ETA's
 *                                  PDF (as the signed-in user), writes it
 *                                  and marks the invoice saved in the
 *                                  database (mark_eta_pdf_saved).
 *   GET  ?uuid=<id>[&name=<file>]  the saved PDF (inline; with
 *                                  &download=1 as an attachment).
 *
 * The mark is the record: the page shows "Saved" from pdf_saved_at, set
 * only here after the file is on disk. When ETA changes an invoice's
 * status the database clears the mark and the page saves it again,
 * replacing this file.
 *
 * Who may: whoever Settings > Page access lets open eta-invoices. The
 * caller's Supabase token is handed to Supabase, which answers
 * can_open_page for that user; nothing in it is trusted as read here.
 *
 * Where: <home>/ienergy-eta-invoices/<uuid>.pdf -- above the document
 * root, so no file can be fetched by URL; only through this script.
 * ===================================================================== */

declare(strict_types=1);

require_once __DIR__ . '/access-cache.php';

const SUPABASE_URL = 'https://ednaedkurjsgvjrvayys.supabase.co';
// The public anon key, the same one the pages carry.
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVkbmFlZGt1cmpzZ3ZqcnZheXlzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE5ODIzNzYsImV4cCI6MjEwNzU1ODM3Nn0.VvBg4YtwZsjmgmTxbf3vin3Oq_WyNTeioz6m-FRQLzA';
const FOLDER_NAME = 'ienergy-eta-invoices';
const MAX_BYTES = 30 * 1024 * 1024;

@set_time_limit(120);
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');

function fail(int $status, string $message): void {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['error' => $message]);
    exit;
}

function json_out(array $data): void {
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data);
    exit;
}

function token(): string {
    foreach ([$_SERVER['HTTP_AUTHORIZATION'] ?? '', $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '', $_SERVER['HTTP_X_SUPABASE_TOKEN'] ?? ''] as $value) {
        $value = trim((string)$value);
        if (stripos($value, 'Bearer ') === 0) $value = trim(substr($value, 7));
        if ($value !== '' && preg_match('/^[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+$/', $value)) return $value;
    }
    return '';
}

/** A request to Supabase as the caller. [status, raw body, content type] */
function supabase_raw(string $method, string $path, string $jwt, ?string $body = null, int $timeout = 15): array {
    $ch = curl_init(SUPABASE_URL . $path);
    $headers = ['apikey: ' . SUPABASE_ANON_KEY, 'Authorization: Bearer ' . $jwt];
    if ($body !== null) $headers[] = 'Content-Type: application/json';
    curl_setopt_array($ch, [
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => $timeout,
        CURLOPT_CONNECTTIMEOUT => 8,
    ]);
    if ($body !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
    $raw = curl_exec($ch);
    $status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $type = (string)curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
    curl_close($ch);
    return [$raw === false ? 0 : $status, $raw === false ? '' : (string)$raw, $type];
}

function rpc(string $name, array $args, string $jwt): array {
    [$status, $raw] = supabase_raw('POST', '/rest/v1/rpc/' . $name, $jwt, json_encode($args));
    return [$status, json_decode($raw, true)];
}

/* ---- Who is asking ------------------------------------------------- */

$jwt = token();
if ($jwt === '') fail(401, 'Not signed in.');

// Remembered for this token for up to five minutes (access-cache.php):
// "Save PDFs to server" calls this script once per invoice.
[$status, $allowed] = access_cached($jwt, 'page:eta-invoices',
    function () use ($jwt) { return rpc('can_open_page', ['p_page' => 'eta-invoices'], $jwt); });
if ($status === 401) fail(401, 'Your sign-in has expired. Sign in again on iEnergy Home.');
if ($status !== 200) fail(502, 'Could not check your access with the database.');
if ($allowed !== true) fail(403, 'The ETA Invoices page is not open to your role.');

/* ---- Which invoice ------------------------------------------------- */

$uuid = (string)($_GET['uuid'] ?? '');
if (!preg_match('/^[A-Za-z0-9]{10,40}$/', $uuid)) fail(400, 'That is not an ETA document ID.');

$root = rtrim((string)($_SERVER['DOCUMENT_ROOT'] ?? ''), '/');
if ($root === '') fail(500, 'Server misconfigured: no document root.');
$base = dirname($root) . '/' . FOLDER_NAME;
$path = $base . '/' . $uuid . '.pdf';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

/* ---- View / download ----------------------------------------------- */

if ($method === 'GET') {
    if (!is_file($path)) fail(404, 'This invoice\'s PDF is not saved on the server yet.');
    $name = preg_replace('/[\x00-\x1f"\\\\\/:*?<>|]+/u', ' ', (string)($_GET['name'] ?? ''));
    $name = trim((string)$name);
    if ($name === '') $name = $uuid . '.pdf';
    if (!preg_match('/\.pdf$/i', $name)) $name .= '.pdf';
    $how = !empty($_GET['download']) ? 'attachment' : 'inline';
    header('Content-Type: application/pdf');
    header('Content-Length: ' . filesize($path));
    header("Content-Disposition: $how; filename=\"$uuid.pdf\"; filename*=UTF-8''" . rawurlencode($name));
    readfile($path);
    exit;
}

/* ---- Save from ETA ------------------------------------------------- */

if ($method === 'POST') {
    [$status, $pdf, $type] = supabase_raw('POST', '/functions/v1/eta-invoices', $jwt,
        json_encode(['action' => 'pdf', 'uuid' => $uuid]), 90);
    if ($status === 0) fail(504, 'The Tax Authority took too long to send the PDF. Try again.');
    if ($status !== 200) {
        $err = json_decode($pdf, true);
        fail($status >= 400 && $status < 600 ? $status : 502, is_array($err) && isset($err['error']) ? (string)$err['error'] : "ETA PDF failed (HTTP $status).");
    }
    if (substr($pdf, 0, 5) !== '%PDF-') fail(502, 'ETA did not send a PDF.');
    if (strlen($pdf) > MAX_BYTES) fail(413, 'The PDF is larger than 30 MB.');

    if (!is_dir($base)) {
        if (!@mkdir($base, 0700, true) && !is_dir($base)) fail(500, 'Could not create the invoices folder on the server.');
        @file_put_contents($base . '/.htaccess', "Require all denied\n");
    }
    // Written beside the target and renamed over it, so a reader never
    // gets half a file and a failed replace keeps the old one.
    $tmp = $path . '.saving';
    if (@file_put_contents($tmp, $pdf) !== strlen($pdf)) { @unlink($tmp); fail(500, 'Could not save the PDF on the server.'); }
    @chmod($tmp, 0600);
    if (!rename($tmp, $path)) { @unlink($tmp); fail(500, 'Could not save the PDF on the server.'); }

    [$status, $marked] = rpc('mark_eta_pdf_saved', ['p_uuid' => $uuid, 'p_size' => strlen($pdf)], $jwt);
    if ($status !== 200) fail(502, 'The PDF was saved, but it could not be marked in the database. Try again.');
    json_out(['saved' => true, 'size' => strlen($pdf), 'known' => $marked === true]);
}

fail(405, 'Method not allowed.');
