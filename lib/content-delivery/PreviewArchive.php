<?php
declare(strict_types=1);

namespace ExeLearningMoodle\ContentDelivery;

use ZipArchive;

/** Extract a web preview, never a published course or a plugin. */
final class PreviewArchive
{
    /** The caller owns an empty private directory and discards it on any failure. */
    public static function extract(
        string $archive,
        string $directory,
        int $maxEntries,
        int $maxBytes,
        callable $allowPath
    ): ?string {
        $zip = new ZipArchive();
        if ($zip->open($archive, ZipArchive::RDONLY) !== true) {
            return 'invalid_zip';
        }
        try {
            return self::unpack($zip, $directory, $maxEntries, $maxBytes, $allowPath);
        } finally {
            $zip->close();
        }
    }

    private static function unpack(
        ZipArchive $zip,
        string $directory,
        int $maxEntries,
        int $maxBytes,
        callable $allowPath
    ): ?string {
        if ($zip->numFiles > $maxEntries) {
            return 'too_many_entries';
        }
        if (is_link($directory) || !is_dir($directory) || scandir($directory) !== ['.', '..']) {
            return 'storage';
        }

        $entries = [];
        for ($i = 0; $i < $zip->numFiles; ++$i) {
            $stat = $zip->statIndex($i);
            if (!isset($stat['name'], $stat['size'], $stat['crc']) || $stat['size'] < 0) {
                return 'invalid_entry';
            }
            $name = $stat['name'];
            $folder = str_ends_with($name, '/');
            $path = $folder ? substr($name, 0, -1) : $name;
            $key = strtolower($path);
            if (strlen($directory) + strlen($name) + 1 >= PHP_MAXPATHLEN || ($folder && $stat['size'] !== 0)
                || !self::safePath($path) || isset($entries[$key]) || !$allowPath($path)) {
                return 'invalid_entry';
            }
            if (!$zip->getExternalAttributesIndex($i, $system, $attributes)) {
                return 'invalid_entry';
            }
            $type = ($attributes >> 16) & 0170000;
            if ($system === ZipArchive::OPSYS_UNIX && $type !== 0 && $type !== ($folder ? 0040000 : 0100000)) {
                return 'invalid_entry';
            }
            if ($stat['size'] > $maxBytes) {
                return 'too_large';
            }
            $maxBytes -= $stat['size'];
            $entries[$key] = [$name, $stat['size'], $stat['crc']];
        }
        if (($entries['index.html'][0] ?? null) !== 'index.html') {
            return 'missing_index';
        }

        foreach ($entries as [$name, $size, $crc]) {
            $target = $directory . '/' . $name;
            $folder = str_ends_with($name, '/');
            $parent = $folder ? $target : dirname($target);
            if (!is_dir($parent) && !@mkdir($parent, 0700, true)) {
                return 'storage';
            }
            if (!$folder && !self::copy($zip, $name, $target, $size, $crc)) {
                return 'storage';
            }
        }
        return null;
    }

    /** Test already decoded, relative file names without rewriting them. */
    public static function safePath(string $path): bool
    {
        if (preg_match('/\A[^\x00-\x1f\x7f:\\\\]+\z/u', $path) !== 1) {
            return false;
        }
        foreach (explode('/', $path) as $part) {
            if ($part === '' || rtrim($part, '. ') !== $part
                || preg_match('/\A(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|\z)/i', $part)) {
                return false;
            }
        }
        return true;
    }

    private static function copy(ZipArchive $zip, string $name, string $target, int $remaining, int $crc): bool
    {
        $in = $zip->getStream($name);
        if ($in === false) {
            return false;
        }
        $out = @fopen($target, 'xb');
        if ($out === false) {
            fclose($in);
            return false;
        }
        try {
            $hash = hash_init('crc32b');
            while ($remaining > 0) {
                $block = fread($in, min($remaining, 65536));
                if ($block === false || $block === '' || fwrite($out, $block) !== strlen($block)) {
                    return false;
                }
                $remaining -= strlen($block);
                hash_update($hash, $block);
            }
            return hash_final($hash, true) === pack('N', $crc)
                && fread($in, 1) === '' && feof($in) && fflush($out);
        } finally {
            fclose($out);
            fclose($in);
        }
    }
}
