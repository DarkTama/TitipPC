package chat

import (
	"bytes"
	"context"
	"image/gif"
	"net/http"
	"strconv"
	"strings"
)

// Animated GIF support. The admin switches it on or off and picks the size limit (stored in server_kv,
// read on every upload and sent to the chat app with the ready frame and /api/chat/me).

const (
	imgGIF = "gif"

	gifKVEnabled = "chat_gif_enabled"
	gifKVMaxMiB  = "chat_gif_max_mib"

	// DefaultGIFMiB is the size limit while the admin never chose one.
	DefaultGIFMiB = 5

	gifMaxSide   = 1024     // longest side of the logical screen, in pixels
	gifMaxFrames = 300      // frames in one GIF
	gifMaxPixels = 64 << 20 // sum of the frame areas: what a full decode may have to hold (64 MiB of paletted pixels)
)

// AllowedGIFMiB: the limits the admin can choose.
func AllowedGIFMiB(n int) bool { return n == 2 || n == 5 || n == 10 }

// GIFSettings returns whether animated GIFs are allowed and the size limit in MiB.
func (c *Core) GIFSettings(ctx context.Context) (bool, int) {
	enabled, mib := true, DefaultGIFMiB
	var raw string
	if c.env.DB.QueryRowContext(ctx, `SELECT v FROM server_kv WHERE k=?`, gifKVEnabled).Scan(&raw) == nil {
		enabled = strings.TrimSpace(raw) != "0"
	}
	if c.env.DB.QueryRowContext(ctx, `SELECT v FROM server_kv WHERE k=?`, gifKVMaxMiB).Scan(&raw) == nil {
		if n, err := strconv.Atoi(strings.TrimSpace(raw)); err == nil && AllowedGIFMiB(n) {
			mib = n
		}
	}
	return enabled, mib
}

// gifMeta is what the chat app learns about GIFs from the ready frame and /api/chat/me.
func (c *Core) gifMeta(ctx context.Context) map[string]any {
	on, mib := c.GIFSettings(ctx)
	return map[string]any{"gifEnabled": on, "gifMaxMiB": mib}
}

// checkGIF validates an uploaded GIF and returns the same animation without any metadata.
//
// Order: the header (DecodeConfig) refuses a logical screen over gifMaxSide; then the blocks are
// walked WITHOUT decoding pixels to count frames and to add up the frame areas (caps gifMaxFrames and
// gifMaxPixels); only then is the whole file decoded once with gif.DecodeAll to be sure it is a real GIF.
// The output is built block by block: comments, plain-text and every application extension go, except
// NETSCAPE2.0 (the loop count), which is rewritten from its one loop sub-block. Frames, colour tables and
// graphic control blocks (delay, disposal, transparency) are copied byte for byte, so nothing is
// re-quantised (an EncodeAll round trip would be lossy for transparent, partial frames).
func checkGIF(b []byte) (clean []byte, w, h int, status int, code string) {
	bad := func(code string) ([]byte, int, int, int, string) {
		return nil, 0, 0, http.StatusUnprocessableEntity, code
	}
	cfg, err := gif.DecodeConfig(bytes.NewReader(b))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		return bad("bad_image")
	}
	if cfg.Width > gifMaxSide || cfg.Height > gifMaxSide {
		return bad("too_big_dimensions")
	}
	out, frames, pixels, err := rewriteGIF(b)
	if err != nil || frames == 0 {
		return bad("bad_image")
	}
	if frames > gifMaxFrames {
		return bad("too_many_frames")
	}
	if pixels > gifMaxPixels {
		return bad("too_big_dimensions")
	}
	full, err := gif.DecodeAll(bytes.NewReader(out))
	if err != nil || len(full.Image) != frames || full.Config.Width != cfg.Width || full.Config.Height != cfg.Height {
		return bad("bad_image")
	}
	return out, cfg.Width, cfg.Height, 0, ""
}

// rewriteGIF walks the blocks of a GIF. It stops early (with the counts so far) once a cap is passed,
// so a hostile file is never walked to its end.
func rewriteGIF(b []byte) (out []byte, frames int, pixels int64, err error) {
	if len(b) < 13 || (string(b[:6]) != "GIF87a" && string(b[:6]) != "GIF89a") {
		return nil, 0, 0, errBadImage
	}
	i := 13
	if b[10]&0x80 != 0 {
		i += 3 << ((b[10] & 7) + 1)
	}
	if i > len(b) {
		return nil, 0, 0, errBadImage
	}
	out = make([]byte, 0, len(b))
	out = append(out, b[:i]...)
	// subBlocks returns the index after a chain of data sub-blocks and its terminator.
	subBlocks := func(j int) (int, error) {
		for {
			if j >= len(b) {
				return 0, errBadImage
			}
			n := int(b[j])
			j++
			if n == 0 {
				return j, nil
			}
			j += n
		}
	}
	for {
		if i >= len(b) {
			return nil, 0, 0, errBadImage // no trailer: truncated
		}
		switch b[i] {
		case 0x3B:
			out = append(out, 0x3B)
			return out, frames, pixels, nil
		case 0x21:
			if i+2 > len(b) {
				return nil, 0, 0, errBadImage
			}
			label := b[i+1]
			end, err := subBlocks(i + 2)
			if err != nil {
				return nil, 0, 0, err
			}
			switch {
			case label == 0xF9: // graphic control: delay, disposal, transparency
				if b[i+2] != 4 || end-i != 8 {
					return nil, 0, 0, errBadImage
				}
				out = append(out, b[i:end]...)
			case label == 0xFF && i+14 <= len(b) && b[i+2] == 11 && string(b[i+3:i+14]) == "NETSCAPE2.0":
				// keep only the loop count: sub-block of 3 bytes starting with 1
				if k := i + 14; k+5 <= len(b) && b[k] == 3 && b[k+1] == 1 {
					out = append(out, 0x21, 0xFF, 11)
					out = append(out, "NETSCAPE2.0"...)
					out = append(out, 3, 1, b[k+2], b[k+3], 0)
				}
			}
			i = end
		case 0x2C:
			if i+10 > len(b) {
				return nil, 0, 0, errBadImage
			}
			fw := int64(b[i+5]) | int64(b[i+6])<<8
			fh := int64(b[i+7]) | int64(b[i+8])<<8
			j := i + 10
			if b[i+9]&0x80 != 0 {
				j += 3 << ((b[i+9] & 7) + 1)
			}
			if j >= len(b) {
				return nil, 0, 0, errBadImage
			}
			j++ // LZW minimum code size
			end, err := subBlocks(j)
			if err != nil {
				return nil, 0, 0, err
			}
			frames++
			pixels += fw * fh
			out = append(out, b[i:end]...)
			i = end
			if frames > gifMaxFrames || pixels > gifMaxPixels {
				return out, frames, pixels, nil
			}
		default:
			return nil, 0, 0, errBadImage
		}
	}
}
