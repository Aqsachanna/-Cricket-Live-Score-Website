<?php
header('Content-Type: application/json');
header('Access-Control-Allow-Origin: *');
header('Cache-Control: no-cache, no-store, must-revalidate');

define('RSS_URLS', [
    'https://www.espncricinfo.com/rss/livescores.xml',
]);

define('FETCH_TIMEOUT', 10);

/**
 * Attempt to load XML from a list of URLs, returning the first successful result.
 */
function fetchXml(array $urls): SimpleXMLElement|false {
    foreach ($urls as $url) {
        $ctx = stream_context_create([
            'http' => [
                'timeout'        => FETCH_TIMEOUT,
                'user_agent'     => 'Mozilla/5.0 (compatible; CricScoreBot/1.0)',
                'follow_location'=> true,
            ],
            'ssl' => [
                'verify_peer'      => false,
                'verify_peer_name' => false,
            ],
        ]);

        $raw = @file_get_contents($url, false, $ctx);
        if ($raw === false) continue;

        // Strip invalid XML characters that can cause parse failures
        $raw = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', '', $raw);

        libxml_use_internal_errors(true);
        $xml = simplexml_load_string($raw);
        if ($xml !== false) return $xml;
    }
    return false;
}

/**
 * Parse a match title into structured team/score data.
 *
 * Supported formats:
 *   "Team1 Score * v Team2 Score"   – Team1 batting (LIVE)
 *   "Team1 Score v Team2 Score *"   – Team2 batting (LIVE)
 *   "Team1 Score v Team2 Score"     – Completed / no live indicator
 *   "Team1 v Team2"                 – Pre-match
 */
function parseScorePieces(string $scoreText): array {
    $scoreText = trim($scoreText);
    if ($scoreText === '') {
        return [
            'score_display' => '',
            'runs'          => '',
            'wickets'       => '',
            'overs'         => '',
            'score_chunks'  => [],
        ];
    }

    $scoreText = preg_replace('/\s+/', ' ', $scoreText);
    preg_match_all('/\d+(?:\/\d+)?(?:\s*\(\s*[\d.]+\s*(?:ov|overs?)?\s*\))?/', $scoreText, $chunks);
    $scoreChunks = array_values(array_filter(array_map('trim', $chunks[0])));
    $primary = end($scoreChunks) ?: $scoreText;

    $runs = '';
    $wickets = '';
    $overs = '';

    if (preg_match('/^(\d+)\/(\d+)/', $primary, $m)) {
        $runs = $m[1];
        $wickets = $m[2];
    } elseif (preg_match('/^(\d+)/', $primary, $m)) {
        $runs = $m[1];
    }

    if (preg_match('/\(([^)]*ov[^)]*)\)/i', $primary, $m)) {
        $overs = trim($m[1]);
    } elseif (preg_match('/(\d+(?:\.\d+)?)\s*ov/i', $primary, $m)) {
        $overs = $m[1] . ' ov';
    }

    return [
        'score_display' => implode(' & ', $scoreChunks) ?: $scoreText,
        'runs'          => $runs,
        'wickets'       => $wickets,
        'overs'         => $overs,
        'score_chunks'  => $scoreChunks,
    ];
}

function splitTeamAndScores(string $segment): array {
    $segment = preg_replace('/\s+/', ' ', trim($segment));
    preg_match_all('/\d+(?:\/\d+)?(?:\s*\(\s*[\d.]+\s*(?:ov|overs?)?\s*\))?/', $segment, $matches);
    $scoreChunks = array_values(array_filter(array_map('trim', $matches[0])));

    $teamName = trim(preg_replace('/\b\d+(?:\/\d+)?(?:\s*\(\s*[\d.]+\s*(?:ov|overs?)?\s*\))?\b/', '', $segment));
    $teamName = preg_replace('/\s*&\s*$/', '', $teamName);
    $teamName = preg_replace('/\s+/', ' ', $teamName);
    $teamName = trim($teamName, " \t\n\r\0\x0B&");

    $scoreParts = parseScorePieces(implode(' & ', $scoreChunks));

    return [
        'team'           => $teamName !== '' ? $teamName : $segment,
        'score_display'  => $scoreParts['score_display'],
        'runs'           => $scoreParts['runs'],
        'wickets'        => $scoreParts['wickets'],
        'overs'          => $scoreParts['overs'],
        'score_chunks'   => $scoreParts['score_chunks'],
    ];
}

function parseTitle(string $title): array {
    $title   = trim($title);
    $isLive  = false;
    $batting = null; // index 0 = team1 batting, 1 = team2 batting

    // Detect and strip the live '*' marker
    if (strpos($title, '*') !== false) {
        $isLive = true;
        if (preg_match('/\*\s*v\b/i', $title)) {
            $batting = 0; // team1 batting, star before 'v'
        } else {
            $batting = 1; // team2 batting, star after 'v'
        }
        $title = str_replace('*', '', $title);
        $title = trim(preg_replace('/\s+/', ' ', $title));
    }

    // Split on ' v ' separator (case-insensitive, word boundaries)
    $parts = preg_split('/\s+v\s+/i', $title, 2);

    if (count($parts) !== 2) {
        // Unrecognised format — return as-is
        return [
            'raw'        => trim($title),
            'team1'      => trim($title),
            'score1'     => '',
            'score1_display' => '',
            'runs1'      => '',
            'wickets1'   => '',
            'overs1'     => '',
            'team2'      => '',
            'score2'     => '',
            'score2_display' => '',
            'runs2'      => '',
            'wickets2'   => '',
            'overs2'     => '',
            'is_live'    => $isLive,
            'batting'    => $batting,
            'status'     => $isLive ? 'LIVE' : 'SCHEDULED',
        ];
    }

    [$left, $right] = array_map('trim', $parts);

    $team1Data = splitTeamAndScores($left);
    $team2Data = splitTeamAndScores($right);

    // Determine human-readable status
    if ($isLive) {
        $status = 'LIVE';
    } elseif ($team1Data['score_display'] !== '' || $team2Data['score_display'] !== '') {
        $status = 'COMPLETED';
    } else {
        $status = 'UPCOMING';
    }

    return [
        'raw'             => $title,
        'team1'           => $team1Data['team'],
        'score1'          => $team1Data['score_display'],
        'score1_display'  => $team1Data['score_display'],
        'runs1'           => $team1Data['runs'],
        'wickets1'        => $team1Data['wickets'],
        'overs1'          => $team1Data['overs'],
        'team2'           => $team2Data['team'],
        'score2'          => $team2Data['score_display'],
        'score2_display'  => $team2Data['score_display'],
        'runs2'           => $team2Data['runs'],
        'wickets2'        => $team2Data['wickets'],
        'overs2'          => $team2Data['overs'],
        'is_live'         => $isLive,
        'batting'         => $batting,
        'status'          => $status,
    ];
}

function guessResultDetail(string $desc, array $parsed): string {
    $text = trim($desc);
    if ($text === '') {
        return '';
    }

    // Prefer explicit 'won by' or result phrases from the RSS description.
    if (preg_match('/\b(won by|beat|defeated)\b/i', $text)) {
        return preg_replace('/\s+/', ' ', trim($text));
    }

    // Fallback: if the description equals the title, return empty to avoid repetition.
    return $text !== $parsed['raw'] ? $text : '';
}

// ── Main ─────────────────────────────────────────────────────────────────────

$xml = fetchXml(RSS_URLS);

if ($xml === false) {
    http_response_code(503);
    echo json_encode([
        'success' => false,
        'error'   => 'Unable to fetch live scores. ESPN Cricinfo RSS feed is unreachable or returned invalid XML.',
        'matches' => [],
    ]);
    exit;
}

$matches  = [];
$channel  = $xml->channel ?? null;
$feedTitle= $channel ? (string)($channel->title ?? 'ESPN Cricinfo Live Scores') : 'ESPN Cricinfo Live Scores';
$items    = $xml->channel->item ?? [];

foreach ($items as $item) {
    $rawTitle = trim((string)($item->title       ?? ''));
    $desc     = trim((string)($item->description ?? ''));
    $link     = trim((string)($item->link        ?? ''));
    $pubDate  = trim((string)($item->pubDate     ?? ''));
    $guid     = trim((string)($item->guid        ?? $link));

    if ($rawTitle === '' || strtolower($rawTitle) === 'livescores') continue;

    $parsed = parseTitle($rawTitle);

    // Extract match ID from link for deduplication
    preg_match('/match\/(\d+)/i', $link, $mId);
    $matchId = $mId[1] ?? md5($link ?: $rawTitle);

    $scorecardRows = [];
    if ($parsed['team1']) {
        $scorecardRows[] = [
            'team' => $parsed['team1'],
            'score_display' => $parsed['score1_display'] !== '' ? $parsed['score1_display'] : '–',
            'runs' => $parsed['runs1'] !== '' ? $parsed['runs1'] : '–',
            'wickets' => $parsed['wickets1'] !== '' ? $parsed['wickets1'] : '–',
            'overs' => $parsed['overs1'] !== '' ? $parsed['overs1'] : '–',
            'role' => $parsed['batting'] === 0 ? 'Batting' : 'Fielding',
        ];
    }
    if ($parsed['team2']) {
        $scorecardRows[] = [
            'team' => $parsed['team2'],
            'score_display' => $parsed['score2_display'] !== '' ? $parsed['score2_display'] : '–',
            'runs' => $parsed['runs2'] !== '' ? $parsed['runs2'] : '–',
            'wickets' => $parsed['wickets2'] !== '' ? $parsed['wickets2'] : '–',
            'overs' => $parsed['overs2'] !== '' ? $parsed['overs2'] : '–',
            'role' => $parsed['batting'] === 1 ? 'Batting' : 'Fielding',
        ];
    }

    $matches[] = [
        'id'            => $matchId,
        'title'         => $rawTitle,
        'link'          => $link,
        'pubDate'       => $pubDate,
        'desc'          => $desc ?: $rawTitle,
        'result_detail' => guessResultDetail($desc, $parsed),
        'scorecard_rows'=> $scorecardRows,
        ...$parsed,
    ];
}

// Sort: LIVE first, then COMPLETED, then UPCOMING
usort($matches, function ($a, $b) {
    $order = ['LIVE' => 0, 'COMPLETED' => 1, 'UPCOMING' => 2, 'SCHEDULED' => 3];
    return ($order[$a['status']] ?? 9) <=> ($order[$b['status']] ?? 9);
});

echo json_encode([
    'success'    => true,
    'feed_title' => $feedTitle,
    'fetched_at' => date('c'),
    'count'      => count($matches),
    'matches'    => $matches,
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
