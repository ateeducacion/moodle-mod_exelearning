<?php

declare(strict_types=1);

namespace ExeLearningMoodle\ContentDelivery;

use InvalidArgumentException;

/** Decide what bytes a host may send for an already authorised, immutable asset. */
final class AssetResponse
{
    /** @return array{status:int, headers:array<string,string>, offset:int, length:int} */
    public static function plan(
        int $size,
        string $etag,
        ?string $range = null,
        ?string $ifNoneMatch = null,
        ?string $ifRange = null,
        bool $head = false
    ): array {
        if ($size < 0 || !preg_match('/\A[a-zA-Z0-9._:-]+\z/', $etag)) {
            throw new InvalidArgumentException('Expected an asset size and an unquoted revision token.');
        }

        $tag = '"' . $etag . '"';
        $headers = ['ETag' => $tag, 'Accept-Ranges' => 'bytes'];
        $status = 200;
        $offset = $length = 0;
        if (self::matches($ifNoneMatch, $etag)) {
            $status = 304;
        } else {
            // We have no Last-Modified validator. Dates and weak tags require the full response.
            $partial = !$head && ($ifRange === null || trim($ifRange) === $tag);
            $slice = $partial ? self::range($range, $size) : null;
            if ($slice === 'unsatisfiable') {
                $status = 416;
                $headers['Content-Range'] = "bytes */$size";
            } else {
                $length = $size;
                if ($slice !== null) {
                    $status = 206;
                    $offset = $slice['start'];
                    $end = $slice['end'];
                    $length = $end - $offset + 1;
                    $headers['Content-Range'] = "bytes $offset-$end/$size";
                }
                $headers['Content-Length'] = (string) $length;
            }
        }

        return ['status' => $status, 'headers' => $headers, 'offset' => $offset, 'length' => $head ? 0 : $length];
    }

    /**
     * Send only the selected bytes of a host-resolved local file, after the host sends headers.
     * @param array{offset:int, length:int} $plan
     */
    public static function stream(string $file, array $plan): bool
    {
        if ($plan['offset'] < 0 || $plan['length'] < 0) {
            return false;
        }
        if ($plan['length'] === 0) {
            return true;
        }
        $input = @fopen($file, 'rb');
        if (!$input) {
            return false;
        }
        $sent = false;
        $output = fopen('php://output', 'wb');
        if ($output !== false) {
            $sent = stream_copy_to_stream($input, $output, $plan['length'], $plan['offset']) === $plan['length'];
            fclose($output);
        }
        fclose($input);
        return $sent;
    }

    /** Weak comparison against a list of entity tags; a malformed list never matches. */
    public static function matches(?string $ifNoneMatch, string $etag): bool
    {
        if ($ifNoneMatch === null) {
            return false;
        }
        if (trim($ifNoneMatch, " \t") === '*') {
            return true;
        }
        // RFC 9110 section 8.8.3: commas may appear inside an opaque tag, so split on quotes.
        $tag = '(?:W\/)?"([\x21\x23-\x7e\x80-\xff]*)"';
        if (preg_match("/\\A[ \\t,]*$tag(?:[ \\t]*,[ \\t,]*$tag)*[ \\t,]*\\z/", $ifNoneMatch) !== 1) {
            return false;
        }
        preg_match_all("/$tag/", $ifNoneMatch, $tags);
        return in_array($etag, $tags[1], true);
    }

    /** @return array{start:int,end:int}|'unsatisfiable'|null Invalid or multipart requests use the full asset. */
    public static function range(?string $range, int $size): array|string|null
    {
        if ($range === null || !preg_match('/\Abytes=([0-9]*)-([0-9]*)\z/i', trim($range), $parts)) {
            return null;
        }
        [, $from, $to] = $parts;
        if ($from === '') {
            if ($to === '') {
                return null;
            }
            $start = max(0, $size - (int) $to);
            $end = $size - 1;
        } else {
            $start = (int) $from;
            if ($to !== '' && (int) $to < $start) {
                return null;
            }
            $end = $to === '' ? $size - 1 : min((int) $to, $size - 1);
        }

        return $start >= $size ? 'unsatisfiable' : ['start' => $start, 'end' => $end];
    }
}
