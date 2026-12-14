package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/gif"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"
)

// animatedGIF makes a GIF of n frames, w x h, that loops loop times (0 = forever, -1 = no loop block).
func animatedGIF(t testing.TB, n, w, h, loop int) []byte {
	t.Helper()
	pal := color.Palette{color.RGBA{0, 0, 0, 255}, color.RGBA{255, 0, 0, 255}, color.RGBA{0, 0, 255, 255}}
	g := &gif.GIF{LoopCount: loop}
	for i := 0; i < n; i++ {
		img := image.NewPaletted(image.Rect(0, 0, w, h), pal)
		img.SetColorIndex(i%w, i%h, uint8(1+i%2))
		g.Image = append(g.Image, img)
		g.Delay = append(g.Delay, 7)
	}
	var b bytes.Buffer
	if err := gif.EncodeAll(&b, g); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// withGIFMetadata inserts a comment, an XMP-like application extension and a plain-text extension after the
// global colour table, the way editors and cameras leave them.
func withGIFMetadata(b []byte) []byte {
	i := 13
	if b[10]&0x80 != 0 {
		i += 3 << ((b[10] & 7) + 1)
	}
	var extra []byte
	extra = append(extra, 0x21, 0xFE, 11)
	extra = append(extra, "SECRET-NOTE"...)
	extra = append(extra, 0)
	extra = append(extra, 0x21, 0xFF, 11)
	extra = append(extra, "XMP DataXMP"...)
	extra = append(extra, 6)
	extra = append(extra, "gps=42"...)
	extra = append(extra, 0)
	out := append([]byte{}, b[:i]...)
	out = append(out, extra...)
	return append(out, b[i:]...)
}

func setGIF(t *testing.T, e *imgEnv, on bool, mib int) {
	t.Helper()
	v := "0"
	if on {
		v = "1"
	}
	for k, val := range map[string]string{gifKVEnabled: v, gifKVMaxMiB: strconv.Itoa(mib)} {
		if _, err := e.c.env.DB.Exec(`INSERT INTO server_kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, k, val); err != nil {
			t.Fatal(err)
		}
	}
}

func doJSON(t *testing.T, e *imgEnv, person int64, method, path, body string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest(method, e.srv.URL+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", e.srv.URL)
	req.Header.Set("X-Person", strconv.FormatInt(person, 10))
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var m map[string]any
	json.NewDecoder(resp.Body).Decode(&m)
	return resp.StatusCode, m
}

func TestGIFSettingsDefaultOnFiveMiB(t *testing.T) {
	e := newImgEnv(t, nil)
	on, mib := e.c.GIFSettings(context.Background())
	if !on || mib != 5 {
		t.Fatalf("default = %v %d, want on 5", on, mib)
	}
	if m := e.c.gifMeta(context.Background()); m["gifEnabled"] != true || m["gifMaxMiB"] != 5 {
		t.Fatalf("meta = %v", m)
	}
}

func TestGIFUploadFollowsTheSwitchAndTheSizeLimit(t *testing.T) {
	e := newImgEnv(t, nil)
	g := animatedGIF(t, 6, 40, 30, 0)
	thumb := jpegBytes(t, 40, 30)
	conv := e.direct[e.kid1.ID]

	st, m := e.post(form{file: g, thumb: thumb, conv: conv, person: e.kid1.ID})
	if st != 200 || m["w"] != float64(40) || m["h"] != float64(30) {
		t.Fatalf("gif on: %d %v", st, m)
	}
	id := m["imageId"].(string)
	var mime string
	var nbytes, tbytes int
	if err := e.c.env.DB.QueryRow(`SELECT mime, bytes, thumb_bytes FROM chat_image WHERE id=?`, id).Scan(&mime, &nbytes, &tbytes); err != nil || mime != "image/gif" || nbytes == 0 || tbytes == 0 {
		t.Fatalf("row: %v %q %d %d", err, mime, nbytes, tbytes)
	}
	if _, err := os.Stat(e.c.images().path(id, "gif", false)); err != nil {
		t.Fatalf("no .gif file: %v", err)
	}
	// the file is served as image/gif, the thumbnail as the still it is
	resp, body := e.get(e.kid1.ID, "/api/chat/img/"+id)
	if resp.StatusCode != 200 || resp.Header.Get("Content-Type") != "image/gif" || !bytes.HasPrefix(body, []byte("GIF89a")) {
		t.Fatalf("serve gif: %d %q", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	resp, body = e.get(e.kid1.ID, "/api/chat/img/"+id+"?t=1")
	if resp.StatusCode != 200 || resp.Header.Get("Content-Type") != "image/jpeg" || body[0] != 0xFF {
		t.Fatalf("serve thumb: %d %q", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	// a message that uses it says it is a GIF
	var gifSeen bool
	if err := e.c.env.DB.QueryRow(`SELECT mime='image/gif' FROM chat_image WHERE id=?`, id).Scan(&gifSeen); err != nil || !gifSeen {
		t.Fatal("mime not stored")
	}

	// switched off: refused, and a still photo still works
	setGIF(t, e, false, 5)
	if st, m := e.post(form{file: g, thumb: thumb, conv: conv, person: e.kid1.ID}); st != 415 || m["code"] != "gif_off" {
		t.Fatalf("gif off: %d %v", st, m)
	}
	if st, _ := e.post(form{file: jpegBytes(t, 20, 20), conv: conv, person: e.kid1.ID}); st != 200 {
		t.Fatalf("jpeg while gif off: %d", st)
	}

	// on again with 2 MiB: a GIF just over 2 MiB is refused, one under it goes through
	setGIF(t, e, true, 2)
	over := append(append([]byte{}, g[:len(g)-1]...), make([]byte, 2<<20)...) // comment-free padding before the trailer is not valid GIF, but the size gate comes first
	over = append(over, ';')
	if st, m := e.post(form{file: over, conv: conv, person: e.kid1.ID}); st != 413 || m["code"] != "too_large" {
		t.Fatalf("over limit: %d %v", st, m)
	}
	if st, _ := e.post(form{file: g, thumb: thumb, conv: conv, person: e.kid1.ID}); st != 200 {
		t.Fatalf("under limit: %d", st)
	}
	// a JPEG still has its own 1.5 MiB cap whatever the GIF limit is
	setGIF(t, e, true, 10)
	big := webpBytes(100, 100, int(e.c.env.Limits.ImageMaxBytes))
	if st, m := e.post(form{file: big, conv: conv, person: e.kid1.ID}); st != 413 {
		t.Fatalf("webp over 1.5 MiB with gif limit 10: %d %v", st, m)
	}
}

func TestGIFDimensionAndFrameCaps(t *testing.T) {
	e := newImgEnv(t, nil)
	conv := e.direct[e.kid1.ID]
	if st, m := e.post(form{file: animatedGIF(t, 2, 1025, 10, 0), conv: conv, person: e.kid1.ID}); st != 422 || m["code"] != "too_big_dimensions" {
		t.Fatalf("1025 wide: %d %v", st, m)
	}
	if st, _ := e.post(form{file: animatedGIF(t, 2, 1024, 8, 0), conv: conv, person: e.kid1.ID}); st != 200 {
		t.Fatalf("1024 wide: %d", st)
	}
	if st, m := e.post(form{file: animatedGIF(t, gifMaxFrames+1, 4, 4, 0), conv: conv, person: e.kid1.ID}); st != 422 || m["code"] != "too_many_frames" {
		t.Fatalf("301 frames: %d %v", st, m)
	}
	if st, _ := e.post(form{file: animatedGIF(t, gifMaxFrames, 4, 4, 0), conv: conv, person: e.kid1.ID}); st != 200 {
		t.Fatalf("300 frames: %d", st)
	}
	// total pixels: 200 frames of 1024x1024 is 200 Mi pixels, over the 64 Mi cap
	if _, _, _, st, code := checkGIF(animatedGIF(t, 70, 1024, 1024, 0)); st != 422 || code != "too_big_dimensions" {
		t.Fatalf("pixel cap: %d %s", st, code)
	}
	// garbage and truncated files
	for name, b := range map[string][]byte{"truncated": animatedGIF(t, 3, 8, 8, 0)[:40], "header only": []byte("GIF89a\x01\x00\x01\x00\x00\x00\x00;")} {
		if st, m := e.post(form{file: b, conv: conv, person: e.kid1.ID}); st != 422 || m["code"] != "bad_image" {
			t.Errorf("%s: %d %v", name, st, m)
		}
	}
	// a GIF cannot be a thumbnail
	if st, m := e.post(form{file: animatedGIF(t, 2, 8, 8, 0), thumb: animatedGIF(t, 2, 8, 8, 0), conv: conv, person: e.kid1.ID}); st != 415 {
		t.Fatalf("gif thumb: %d %v", st, m)
	}
}

func TestGIFMetadataGoesAndTheLoopCountStays(t *testing.T) {
	src := withGIFMetadata(animatedGIF(t, 5, 32, 24, 3))
	if !bytes.Contains(src, []byte("SECRET-NOTE")) || !bytes.Contains(src, []byte("gps=42")) {
		t.Fatal("test file has no metadata")
	}
	clean, w, h, st, code := checkGIF(src)
	if st != 0 {
		t.Fatalf("checkGIF: %d %s", st, code)
	}
	if bytes.Contains(clean, []byte("SECRET-NOTE")) || bytes.Contains(clean, []byte("gps=42")) || bytes.Contains(clean, []byte("XMP Data")) {
		t.Fatal("metadata survived")
	}
	if w != 32 || h != 24 {
		t.Fatalf("size %dx%d", w, h)
	}
	before, _ := gif.DecodeAll(bytes.NewReader(src))
	after, err := gif.DecodeAll(bytes.NewReader(clean))
	if err != nil {
		t.Fatal(err)
	}
	if len(after.Image) != 5 || after.LoopCount != 3 || after.LoopCount != before.LoopCount {
		t.Fatalf("frames %d loop %d (was %d)", len(after.Image), after.LoopCount, before.LoopCount)
	}
	for i := range after.Image {
		if after.Delay[i] != 7 || !bytes.Equal(after.Image[i].Pix, before.Image[i].Pix) {
			t.Fatalf("frame %d changed", i)
		}
	}
	// the loop-forever block (NETSCAPE2.0 with 0) is kept too, and a GIF without it stays without it
	forever, _, _, _, _ := checkGIF(animatedGIF(t, 3, 8, 8, 0))
	if g, _ := gif.DecodeAll(bytes.NewReader(forever)); g.LoopCount != 0 || !bytes.Contains(forever, []byte("NETSCAPE2.0")) {
		t.Fatalf("loop forever lost: %d", g.LoopCount)
	}
	once, _, _, _, _ := checkGIF(animatedGIF(t, 3, 8, 8, -1))
	if bytes.Contains(once, []byte("NETSCAPE2.0")) {
		t.Fatal("a loop block appeared")
	}
}

func TestGIFIsDeletedByRetentionAndSweep(t *testing.T) {
	e := newImgEnv(t, nil)
	conv := e.direct[e.kid1.ID]
	st, m := e.post(form{file: animatedGIF(t, 4, 16, 16, 0), thumb: jpegBytes(t, 16, 16), conv: conv, person: e.kid1.ID})
	if st != 200 {
		t.Fatalf("upload: %d %v", st, m)
	}
	id := m["imageId"].(string)
	s := e.c.images()
	main, thumb := s.path(id, "gif", false), s.path(id, "gif", true)
	for _, p := range []string{main, thumb} {
		if _, err := os.Stat(p); err != nil {
			t.Fatal(err)
		}
	}
	// the sweep knows the .gif names: a gif with a row is kept ...
	if !isKnownImageFile(id+".gif", map[string]string{id: "gif"}) || !isKnownImageFile(id+".t.gif", map[string]string{id: "gif"}) || isKnownImageFile(id+".gif", map[string]string{id: "jpg"}) {
		t.Fatal("isKnownImageFile does not know .gif")
	}
	// ... and deleting the image removes both files and the row
	if err := e.c.DeleteImageFiles([]string{id}); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{main, thumb} {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("%s left behind", p)
		}
	}
	var n int
	e.c.env.DB.QueryRow(`SELECT COUNT(*) FROM chat_image WHERE id=?`, id).Scan(&n)
	if n != 0 {
		t.Fatal("row left")
	}
}

func TestAdminSettingsGIFSwitchAndLimit(t *testing.T) {
	e := newImgEnv(t, nil)
	post := func(body string) (int, map[string]any) {
		return doJSON(t, e, e.admin.ID, "POST", "/api/chat/admin/settings", body)
	}
	if st, m := post(`{"gifEnabled":false,"gifMaxMiB":10}`); st != 200 || m["gifEnabled"] != false || m["gifMaxMiB"] != float64(10) {
		t.Fatalf("save: %d %v", st, m)
	}
	if on, mib := e.c.GIFSettings(context.Background()); on || mib != 10 {
		t.Fatalf("stored %v %d", on, mib)
	}
	if st, m := post(`{"gifMaxMiB":7}`); st != 400 || m["code"] != "bad_gif_max" {
		t.Fatalf("bad limit: %d %v", st, m)
	}
	if st, m := doJSON(t, e, e.admin.ID, "GET", "/api/chat/admin/settings", ""); st != 200 || m["gifEnabled"] != false || m["gifMaxMiB"] != float64(10) {
		t.Fatalf("get: %d %v", st, m)
	}
	if st, _ := doJSON(t, e, e.kid1.ID, "POST", "/api/chat/admin/settings", `{"gifEnabled":true}`); st != 403 {
		t.Fatalf("a child changed it: %d", st)
	}
}
