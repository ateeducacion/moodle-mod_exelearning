<?php

declare(strict_types=1);

namespace ExeLearningMoodle\ContentDelivery;

use ZipArchive;

/** Extract a web preview, never a published course or a plugin. */
final class PreviewArchive
{
    /**
     * The caller owns an empty private directory and discards it on any failure or exception.
     *
     * @param callable(string):bool $allowPath Called once for every file and directory path the
     *                                          extraction would create, implicit parents included.
     */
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

    /** @param callable(string):bool $allowPath */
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

        /** @var array<string, array{string, int, int}> $entries explicit entries by folded path */
        $entries = [];
        /** @var array<string, array{string, string}> $nodes every path the extraction creates */
        $nodes = [];
        for ($i = 0; $i < $zip->numFiles; ++$i) {
            $stat = $zip->statIndex($i);
            if (
                !is_array($stat) || $stat['encryption_method'] !== ZipArchive::EM_NONE
                || !in_array($stat['comp_method'], [ZipArchive::CM_STORE, ZipArchive::CM_DEFLATE], true)
            ) {
                return 'invalid_entry';
            }
            $name = $stat['name'];
            $folder = str_ends_with($name, '/');
            $path = $folder ? substr($name, 0, -1) : $name;
            // PHP cannot open a target of PHP_MAXPATHLEN - 1 bytes, although mkdir() can create it.
            if (
                strlen($directory) + strlen($name) + 2 >= PHP_MAXPATHLEN || ($folder && $stat['size'] !== 0)
                || !self::safePath($path) || !self::claim($nodes, $path, $folder, $allowPath)
            ) {
                return 'invalid_entry';
            }
            // ZIP files may omit directories that the extractor still has to create.
            if (count($nodes) > $maxEntries) {
                return 'too_many_entries';
            }
            $listed = $zip->getExternalAttributesIndex($i, $system, $attributes);
            /** @var int $attributes */
            $type = ($attributes >> 16) & 0170000;
            $special = $system === ZipArchive::OPSYS_UNIX && $type !== 0 && $type !== ($folder ? 0040000 : 0100000);
            if (!$listed || $special) {
                return 'invalid_entry';
            }
            if ($stat['size'] > $maxBytes) {
                return 'too_large';
            }
            $maxBytes -= $stat['size'];
            $entries[self::fold($path)] = [$name, $stat['size'], $stat['crc']];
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

    /**
     * Record a path and its parents, refusing aliases, file and folder clashes and denied paths.
     *
     * @param array<string, array{string, string}> $nodes folded path => [spelling, file|dir|listed]
     * @param callable(string):bool $allowPath
     */
    private static function claim(array &$nodes, string $path, bool $folder, callable $allowPath): bool
    {
        $parts = explode('/', $path);
        $last = array_pop($parts);
        $prefix = '';
        foreach ($parts as $part) {
            $prefix .= $part . '/';
            if (!self::node($nodes, substr($prefix, 0, -1), 'dir', $allowPath)) {
                return false;
            }
        }
        return self::node($nodes, $prefix . $last, $folder ? 'listed' : 'file', $allowPath);
    }

    /**
     * @param array<string, array{string, string}> $nodes
     * @param callable(string):bool $allowPath
     */
    private static function node(array &$nodes, string $path, string $kind, callable $allowPath): bool
    {
        $key = self::fold($path);
        if (!isset($nodes[$key])) {
            if (!$allowPath($path)) {
                return false;
            }
            $nodes[$key] = [$path, $kind];
            return true;
        }
        [$spelling, $known] = $nodes[$key];
        if (
            $spelling !== $path || $known === 'file' || $kind === 'file'
            || ($kind === 'listed' && $known === 'listed')
        ) {
            return false;
        }
        // A parent is shared; a folder created as a parent may be listed once.
        if ($kind === 'listed') {
            $nodes[$key][1] = 'listed';
        }
        return true;
    }

    /** Lower-case ASCII only, whatever the locale. */
    private static function fold(string $path): string
    {
        return strtr($path, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz');
    }

    /**
     * Test an already decoded, relative file name without rewriting it.
     *
     * Accepts only names that are safe on Linux, macOS and Windows file systems: no absolute
     * paths, empty, dot or dot-dot segments, control or Windows reserved characters, trailing
     * dots or spaces, or reserved device names. A host reading an old file on a compatible
     * filesystem can allow a literal question mark. Extraction always uses the portable rules.
     */
    public static function safePath(string $path, bool $allowQuestionMark = false): bool
    {
        if (
            (!$allowQuestionMark && str_contains($path, '?'))
            || preg_match('/\A[^\x00-\x1f\x7f:\\\\<>"|*]+\z/u', $path) !== 1
        ) {
            return false;
        }
        foreach (explode('/', $path) as $part) {
            if (
                $part === '' || rtrim($part, '. ') !== $part
                || preg_match('/\A(?:CON|PRN|AUX|NUL|(?:COM|LPT)[1-9¹²³])(?:\.|\z)/iu', $part) === 1
            ) {
                return false;
            }
        }
        return true;
    }

    private static function copy(ZipArchive $zip, string $name, string $target, int $remaining, int $crc): bool
    {
        $in = $zip->getStream($name);
        if ($in === false || ($out = @fopen($target, 'xb')) === false) {
            return false;
        }
        try {
            $hash = hash_init('crc32b');
            while ($remaining > 0) {
                // libzip reports a size that does not match the data as a warning on read.
                $block = @fread($in, min($remaining, 65536));
                if ($block === false || $block === '' || fwrite($out, $block) !== strlen($block)) {
                    return false;
                }
                $remaining -= strlen($block);
                hash_update($hash, $block);
            }
            return hash_final($hash, true) === pack('N', $crc)
                && @fread($in, 1) === '' && feof($in) && fflush($out);
        } finally {
            fclose($out);
            fclose($in);
        }
    }
}
