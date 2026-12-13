package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"testing"
	"time"
)

const day = int64(86400)

// imgMsg stores a photo message (kind image) in conv with its image file and row.
func (r *retRig) imgMsg(n int, conv int64, createdAt int64) (msgID int64, imgID string) {
	r.t.Helper()
	imgID = hexID(1000 + n)
	at := createdAt
	r.seedImage(imgID, r.kid1.ID, createdAt, &at)
	if _, err := r.db.Exec(`UPDATE chat_image SET conv_id=? WHERE id=?`, conv, imgID); err != nil {
		r.t.Fatal(err)
	}
	res, err := r.db.Exec(`INSERT INTO chat_msg(conv_id, sender_id, kind, body, image_id, created_at) VALUES(?,?,?,?,?,?)`,
		conv, r.kid1.ID, "image", fmt.Sprintf("cap%d", n), imgID, createdAt)
	if err != nil {
		r.t.Fatal(err)
	}
	msgID, _ = res.LastInsertId()
	return
}

func (r *retRig) count(q string, args ...any) int {
	r.t.Helper()
	var n int
	if err := r.db.QueryRow(q, args...).Scan(&n); err != nil {
		r.t.Fatal(err)
	}
	return n
}

func (r *retRig) imgFile(id string) bool {
	_, err := os.Stat(r.core.images().path(id, "jpg", false))
	return err == nil
}

func TestPhotoRetentionDeletesImagesKeepsMessages(t *testing.T) {
	r := newRetRig(t, time.UTC)
	now := r.now.Load()
	ctx := context.Background()
	if err := r.core.SetPhotoRetention(ctx, "1w", 3); err != nil {
		t.Fatal(err)
	}
	oldMsg, oldImg := r.imgMsg(1, r.group, now-10*day)
	newMsg, newImg := r.imgMsg(2, r.group, now-2*day)
	if _, err := r.core.RunRetention(ctx, time.Unix(now, 0)); err != nil {
		t.Fatal(err)
	}
	if r.count(`SELECT COUNT(*) FROM chat_msg WHERE id=?`, oldMsg) != 1 {
		t.Fatal("the message with an old photo must stay")
	}
	if r.count(`SELECT COUNT(*) FROM chat_image WHERE id=?`, oldImg) != 0 || r.imgFile(oldImg) {
		t.Fatal("old photo row and file must go")
	}
	if r.count(`SELECT COUNT(*) FROM chat_image WHERE id=?`, newImg) != 1 || !r.imgFile(newImg) || r.count(`SELECT COUNT(*) FROM chat_msg WHERE id=?`, newMsg) != 1 {
		t.Fatal("a photo inside the window must stay")
	}
	m, err := r.core.Message(ctx, oldMsg)
	if err != nil {
		t.Fatal(err)
	}
	if v := r.core.View(Principal{PersonID: r.kid2.ID}, m); !v.ImageDeleted || v.ImageID != "" || v.Body != "cap1" {
		t.Fatalf("view of a message without its photo: %+v", v)
	}
	m, _ = r.core.Message(ctx, newMsg)
	if v := r.core.View(Principal{PersonID: r.kid2.ID}, m); v.ImageDeleted || v.ImageID != newImg {
		t.Fatalf("view of a kept photo: %+v", v)
	}
}

func TestPhotoRetentionSameKeepsPhotosUntilMessages(t *testing.T) {
	r := newRetRig(t, time.UTC)
	now := r.now.Load()
	_, img := r.imgMsg(1, r.group, now-60*day) // inside 3 months
	if _, err := r.core.RunRetention(context.Background(), time.Unix(now, 0)); err != nil {
		t.Fatal(err)
	}
	if got := r.core.PhotoRetention(context.Background()); got != "same" {
		t.Fatalf("default %q", got)
	}
	if !r.imgFile(img) {
		t.Fatal("default setting must change nothing")
	}
}

func TestPhotoRetentionClampedToMessageMonths(t *testing.T) {
	r := newRetRig(t, time.UTC)
	ctx := context.Background()
	for _, tc := range []struct {
		photo  string
		months int
		want   string
	}{{"3m", 1, "same"}, {"1m", 1, "1m"}, {"2w", 1, "2w"}, {"3m", 3, "3m"}, {"3m", 12, "3m"}} {
		if got := ClampPhotoRetention(tc.photo, tc.months); got != tc.want {
			t.Errorf("clamp %s/%d = %s", tc.photo, tc.months, got)
		}
	}
	if r.core.SetPhotoRetention(ctx, "5y", 3) == nil {
		t.Fatal("unknown value must be refused")
	}
	// through the API: 3m with 1 month of messages is stored as same
	w := r.do(r.admin.ID, "POST", "/api/chat/admin/settings", `{"retentionMonths":1,"photoRetention":"3m"}`)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	var got struct{ PhotoRetention string }
	_ = json.Unmarshal(w.Body.Bytes(), &got)
	if got.PhotoRetention != "same" {
		t.Fatalf("api answered %q", got.PhotoRetention)
	}
	if w := r.do(r.admin.ID, "POST", "/api/chat/admin/settings", `{"photoRetention":"2w"}`); w.Code != 200 {
		t.Fatal(w.Code)
	}
	// lowering message months later clamps what is stored
	r.do(r.admin.ID, "POST", "/api/chat/admin/settings", `{"retentionMonths":12,"photoRetention":"3m"}`)
	r.do(r.admin.ID, "POST", "/api/chat/admin/settings", `{"retentionMonths":1}`)
	if g := r.core.PhotoRetention(ctx); g != "same" {
		t.Fatalf("after lowering months: %q", g)
	}
	if w := r.do(r.admin.ID, "POST", "/api/chat/admin/settings", `{"photoRetention":"forever"}`); w.Code != 400 {
		t.Fatalf("bad value: %d", w.Code)
	}
	if w := r.do(r.kid1.ID, "POST", "/api/chat/admin/settings", `{"photoRetention":"1w"}`); w.Code != 403 {
		t.Fatalf("kid: %d", w.Code)
	}
}

func TestPhotoPreviewCountsBytesWithoutDeleting(t *testing.T) {
	r := newRetRig(t, time.UTC)
	now := r.now.Load()
	_, a := r.imgMsg(1, r.group, now-10*day)
	r.imgMsg(2, r.group, now-20*day)
	_, keep := r.imgMsg(3, r.group, now-1*day)
	w := r.do(r.admin.ID, "GET", "/api/chat/admin/retention/preview?months=3&photo=1w", "")
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	var p struct {
		Messages, Images, Bytes, PhotoImages, PhotoBytes int64
		PhotoRetention                                   string
	}
	_ = json.Unmarshal(w.Body.Bytes(), &p)
	if p.PhotoImages != 2 || p.PhotoBytes <= 0 || p.PhotoRetention != "1w" || p.Messages != 0 {
		t.Fatalf("preview %+v", p)
	}
	if w := r.do(r.admin.ID, "GET", "/api/chat/admin/retention/preview?months=1&photo=3m", ""); w.Code != 200 {
		t.Fatal(w.Code)
	} else {
		_ = json.Unmarshal(w.Body.Bytes(), &p)
		if p.PhotoRetention != "same" {
			t.Fatalf("clamped preview %+v", p)
		}
	}
	if !r.imgFile(a) || !r.imgFile(keep) {
		t.Fatal("a preview must delete nothing")
	}
}

// seedClearFixture: group has old (100 d), month-old (40 d), week-old (10 d) and new (1 d) photo
// messages; the direct conversation has one old photo message and one old text.
func seedClearFixture(r *retRig) (direct int64) {
	now := r.now.Load()
	direct, _ = r.core.EnsureDirect(context.Background(), r.admin.ID, r.kid1.ID)
	r.imgMsg(1, r.group, now-100*day)
	r.imgMsg(2, r.group, now-40*day)
	r.imgMsg(3, r.group, now-10*day)
	r.imgMsg(4, r.group, now-1*day)
	r.imgMsg(5, direct, now-100*day)
	r.db.Exec(`INSERT INTO chat_msg(conv_id, sender_id, kind, body, created_at) VALUES(?,?,?,?,?)`, direct, r.kid1.ID, "text", "hi", now-100*day)
	return
}

func TestManualClearMatrix(t *testing.T) {
	for _, what := range []string{"all", "photos"} {
		for _, where := range []string{"all", "group"} {
			for _, rng := range []string{"all", "1w", "1m", "3m"} {
				name := what + "/" + where + "/" + rng
				t.Run(name, func(t *testing.T) {
					r := newRetRig(t, time.UTC)
					direct := seedClearFixture(r)
					_ = direct
					conv := int64(0)
					if where == "group" {
						conv = r.group
					}
					// expected from the fixture
					ages := map[int64][]int64{r.group: {100, 40, 10, 1}, direct: {100}}
					minAge := map[string]int64{"all": 0, "1w": 7, "1m": 30, "3m": 90}[rng]
					wantImgs, wantMsgs := int64(0), int64(0)
					for c, list := range ages {
						if conv != 0 && c != conv {
							continue
						}
						for _, a := range list {
							if a > minAge || (rng == "all") {
								wantImgs++
								wantMsgs++
							}
						}
					}
					if conv == 0 && (rng == "all" || minAge < 100) {
						wantMsgs++ // the old text in the direct conversation (100 d)
					}
					body := fmt.Sprintf(`{"what":%q,"conv":%d,"range":%q}`, what, conv, rng)
					q := fmt.Sprintf("?what=%s&conv=%d&range=%s", what, conv, rng)
					pw := r.do(r.admin.ID, "GET", "/api/chat/admin/clear/preview"+q, "")
					var pv ClearCounts
					_ = json.Unmarshal(pw.Body.Bytes(), &pv)
					if pw.Code != 200 || pv.Images != wantImgs || pv.Bytes <= 0 && wantImgs > 0 {
						t.Fatalf("preview %d %+v want imgs %d", pw.Code, pv, wantImgs)
					}
					if what == "all" && pv.Messages != wantMsgs || what == "photos" && pv.Messages != 0 {
						t.Fatalf("preview messages %+v want %d", pv, wantMsgs)
					}
					totalMsgs := r.count(`SELECT COUNT(*) FROM chat_msg`)
					w := r.do(r.admin.ID, "POST", "/api/chat/admin/clear", body)
					var res ClearCounts
					_ = json.Unmarshal(w.Body.Bytes(), &res)
					if w.Code != 200 || res.Images != pv.Images || res.Messages != pv.Messages || res.Bytes != pv.Bytes {
						t.Fatalf("result %d %+v vs preview %+v", w.Code, res, pv)
					}
					wantLeft := totalMsgs
					if what == "all" {
						wantLeft -= int(wantMsgs)
					}
					if got := r.count(`SELECT COUNT(*) FROM chat_msg`); got != wantLeft {
						t.Fatalf("messages left %d want %d", got, wantLeft)
					}
					if what == "photos" {
						if got := r.count(`SELECT COUNT(*) FROM chat_msg WHERE kind='image' AND image_id IS NULL`); int64(got) != wantImgs {
							t.Fatalf("placeholders %d want %d", got, wantImgs)
						}
					}
					if got := r.count(`SELECT COUNT(*) FROM chat_image`); int64(got) != 5-wantImgs {
						t.Fatalf("images left %d want %d", got, 5-wantImgs)
					}
					if r.count(`SELECT COUNT(*) FROM audit WHERE action='chat.clear'`) != 1 {
						t.Fatal("one audit row per clear")
					}
				})
			}
		}
	}
}

func TestManualClearBatches(t *testing.T) {
	r := newRetRig(t, time.UTC)
	now := r.now.Load()
	for i := 0; i < retentionBatchSize+20; i++ {
		r.seedMsg(r.kid1.ID, "m"+strconv.Itoa(i), "", 0, now-100*day)
	}
	var purged int
	r.core.env.OnPurge = append(r.core.env.OnPurge, func(ids []int64) { purged += len(ids) })
	res, err := r.core.ClearNow(context.Background(), time.Unix(now, 0), ClearRequest{What: "all", Range: "all"})
	if err != nil || res.Messages != int64(retentionBatchSize+20) || purged != retentionBatchSize+20 {
		t.Fatalf("%+v %v purged %d", res, err, purged)
	}
}

func TestManualClearAdminOnly(t *testing.T) {
	r := newRetRig(t, time.UTC)
	seedClearFixture(r)
	before := r.count(`SELECT COUNT(*) FROM chat_msg`)
	for _, who := range []int64{r.kid1.ID, r.kid2.ID, 0} {
		w := r.do(who, "POST", "/api/chat/admin/clear", `{"what":"all","conv":0,"range":"all"}`)
		want := 403
		if who == 0 {
			want = 401
		}
		if w.Code != want {
			t.Errorf("person %d: %d", who, w.Code)
		}
		if g := r.do(who, "GET", "/api/chat/admin/clear/preview?what=all&range=all", ""); g.Code != want {
			t.Errorf("preview person %d: %d", who, g.Code)
		}
	}
	if r.count(`SELECT COUNT(*) FROM chat_msg`) != before || r.count(`SELECT COUNT(*) FROM audit WHERE action='chat.clear'`) != 0 {
		t.Fatal("a refused request must change nothing")
	}
	for _, bad := range []string{`{"what":"x","range":"all"}`, `{"what":"all","range":"1y"}`, `{"what":"all","conv":-1,"range":"all"}`, `{}`} {
		if w := r.do(r.admin.ID, "POST", "/api/chat/admin/clear", bad); w.Code != 400 {
			t.Errorf("%s: %d", bad, w.Code)
		}
	}
}

func TestClearAuditHasCountsOnly(t *testing.T) {
	r := newRetRig(t, time.UTC)
	r.seedMsg(r.kid1.ID, "SECRET-TEXT", "", 0, r.now.Load()-100*day)
	r.do(r.admin.ID, "POST", "/api/chat/admin/clear", `{"what":"all","conv":0,"range":"all"}`)
	var detail string
	if err := r.db.QueryRow(`SELECT detail FROM audit WHERE action='chat.clear'`).Scan(&detail); err != nil {
		t.Fatal(err)
	}
	if detail != "what=all conv=0 range=all msgs=1 imgs=0 bytes=0" {
		t.Fatalf("detail %q", detail)
	}
}

func TestRemovedImageRequestIs404Not500(t *testing.T) {
	r := newRetRig(t, time.UTC)
	now := r.now.Load()
	_, img := r.imgMsg(1, r.group, now-10*day)
	if w := r.do(r.kid2.ID, "GET", "/api/chat/img/"+img, ""); w.Code != 200 {
		t.Fatalf("before: %d", w.Code)
	}
	r.do(r.admin.ID, "POST", "/api/chat/admin/clear", `{"what":"photos","conv":0,"range":"all"}`)
	for _, u := range []string{"/api/chat/img/" + img, "/api/chat/img/" + img + "?t=1"} {
		if w := r.do(r.kid2.ID, "GET", u, ""); w.Code != 404 && w.Code != 410 {
			t.Fatalf("%s: %d", u, w.Code)
		}
	}
	// row present, file gone
	_, img2 := r.imgMsg(2, r.group, now-1*day)
	_ = os.Remove(r.core.images().path(img2, "jpg", false))
	_ = os.Remove(r.core.images().path(img2, "jpg", true))
	if w := r.do(r.kid2.ID, "GET", "/api/chat/img/"+img2, ""); w.Code != 410 {
		t.Fatalf("file gone: %d", w.Code)
	}
	// the list API marks the message
	w := r.do(r.kid2.ID, "GET", "/api/chat/msgs?conv="+strconv.FormatInt(r.group, 10), "")
	var l struct{ Msgs []MsgView }
	_ = json.Unmarshal(w.Body.Bytes(), &l)
	marked := 0
	for _, m := range l.Msgs {
		if m.ImageDeleted {
			marked++
		}
	}
	if w.Code != 200 || marked != 1 {
		t.Fatalf("list %d imageDeleted marked %d: %s", w.Code, marked, w.Body.String())
	}
}

func TestClearBroadcastsPurgeFrame(t *testing.T) {
	r := newHubRig(t, nil)
	tc, _ := r.dialAs(r.a.ID, "")
	ctx := context.Background()
	r.core.env.DB.Exec(`INSERT INTO chat_msg(conv_id, sender_id, kind, body, created_at) VALUES(?,?,?,?,?)`, r.family, r.a.ID, "text", "x", 1_000)
	if _, err := r.core.ClearNow(ctx, time.Unix(r.now.Load(), 0), ClearRequest{What: "all", Conv: r.family, Range: "all"}); err != nil {
		t.Fatal(err)
	}
	f := tc.read()
	if f["t"] != "purge" || int64(f["conv"].(float64)) != r.family || f["what"] != "all" || f["before"].(float64) != 0 {
		t.Fatalf("frame %v", f)
	}
	// nothing deleted, no frame
	if _, err := r.core.ClearNow(ctx, time.Unix(r.now.Load(), 0), ClearRequest{What: "all", Conv: r.family, Range: "all"}); err != nil {
		t.Fatal(err)
	}
	tc.expectNone(150 * time.Millisecond)
}
