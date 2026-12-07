package passkey

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-contrib/sessions"
	"github.com/gin-contrib/sessions/cookie"
	"github.com/gin-gonic/gin"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/dbtest"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/web/session"
)

func TestPasskeyUserManagementRoles(t *testing.T) {
	const origin = "https://panel.example.net"
	dbtest.InitDB(t, filepath.Join(t.TempDir(), "x-ui.db"))
	db := database.GetDB()
	for _, identity := range []struct {
		id   string
		role model.PanelRole
	}{
		{OwnerID, model.PanelRoleManager}, // Existing creator before role migration.
		{"admin", model.PanelRoleAdmin},
		{"manager", model.PanelRoleManager},
	} {
		credential := identity.id + "-key"
		user := model.PanelPasskey{ID: identity.id, Name: identity.id, Role: identity.role, CredentialID: &credential}
		if err := db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}
	}
	var workspace model.User
	if err := db.First(&workspace).Error; err != nil {
		t.Fatal(err)
	}
	svc, err := New(origin, "/")
	if err != nil {
		t.Fatal(err)
	}
	router := gin.New()
	router.Use(sessions.Sessions("3x-ui", cookie.NewStore([]byte("passkey-roles-test-signing-secret"))))
	router.Use(func(c *gin.Context) { c.Set(session.PasskeyOnly, true) })
	router.GET("/test/session/:id", func(c *gin.Context) {
		if err := session.SetPasskeyLogin(c, &workspace, c.Param("id")); err != nil {
			c.Status(http.StatusInternalServerError)
			return
		}
		csrf, err := session.EnsureCSRFToken(c)
		if err != nil {
			c.Status(http.StatusInternalServerError)
			return
		}
		c.String(http.StatusOK, csrf)
	})
	svc.Register(router.Group(""), func(c *gin.Context) string { return c.RemoteIP() })

	login := func(id string) func(path, body string, status int) {
		t.Helper()
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/test/session/"+id, nil))
		cookies := w.Result().Cookies()
		if w.Code != http.StatusOK || len(cookies) == 0 {
			t.Fatalf("login %s: %d", id, w.Code)
		}
		return func(path, body string, status int) {
			t.Helper()
			method := http.MethodGet
			if body != "" {
				method = http.MethodPost
			}
			req := httptest.NewRequest(method, "/passkeys/"+path, strings.NewReader(body))
			req.AddCookie(cookies[len(cookies)-1])
			req.Header.Set("Origin", origin)
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set(session.CSRFHeaderName, w.Body.String())
			response := httptest.NewRecorder()
			router.ServeHTTP(response, req)
			if response.Code != status {
				t.Fatalf("%s %s as %s = %d, want %d: %s", method, path, id, response.Code, status, response.Body.String())
			}
		}
	}
	owner, admin, manager := login(OwnerID), login("admin"), login("manager")
	owner("accounts", "", http.StatusOK)
	manager("accounts", "", http.StatusForbidden)
	manager("invites", `{"name":"Denied","role":"admin"}`, http.StatusForbidden)
	manager("accounts/admin/delete", `{}`, http.StatusForbidden)
	manager("accounts/manager/role", `{"role":"admin"}`, http.StatusForbidden)
	admin("accounts/owner/role", `{"role":"manager"}`, http.StatusForbidden)
	admin("accounts/owner/delete", `{}`, http.StatusForbidden)
	admin("invites", `{"name":"Invalid creator","role":"owner"}`, http.StatusBadRequest)
	admin("invites", `{"name":"Default invite"}`, http.StatusCreated)
	admin("invites", `{"name":"Admin invite","role":"admin"}`, http.StatusCreated)
	for name, role := range map[string]model.PanelRole{"Default invite": model.PanelRoleManager, "Admin invite": model.PanelRoleAdmin} {
		var invite model.PanelPasskey
		if err := db.Where("name = ?", name).First(&invite).Error; err != nil || invite.Role != role {
			t.Fatalf("invite %s: role = %q, err = %v", name, invite.Role, err)
		}
	}
	manager("accounts/admin/name", `{"name":"Denied"}`, http.StatusForbidden)
	admin("accounts/owner/name", `{"name":"Taken over"}`, http.StatusForbidden)
	admin("accounts/manager/name", `{"name":"   "}`, http.StatusBadRequest)
	admin("accounts/missing/name", `{"name":"Nobody"}`, http.StatusNotFound)
	admin("accounts/manager/name", `{"name":" Renamed manager "}`, http.StatusNoContent)
	owner("accounts/owner/name", `{"name":"Renamed owner"}`, http.StatusNoContent)
	for id, name := range map[string]string{OwnerID: "Renamed owner", "manager": "Renamed manager"} {
		var renamed model.PanelPasskey
		if err := db.First(&renamed, "id = ?", id).Error; err != nil || renamed.Name != name {
			t.Fatalf("rename %s: name = %q, err = %v", id, renamed.Name, err)
		}
	}
	admin("accounts/manager/role", `{"role":"admin"}`, http.StatusNoContent)
	manager("accounts", "", http.StatusOK)
	owner("accounts/manager/role", `{"role":"manager"}`, http.StatusNoContent)
	manager("accounts", "", http.StatusForbidden)
	admin("accounts/manager/delete", `{}`, http.StatusNoContent)
	admin("accounts/manager/delete", `{}`, http.StatusNotFound)
	owner("accounts", "", http.StatusOK)
}

func TestPasskeySessionKeyPersistsOutsideDatabase(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XUI_DB_FOLDER", dir)
	first, err := SessionKey()
	if err != nil {
		t.Fatal(err)
	}
	second, err := SessionKey()
	if err != nil || len(first) != 32 || !bytes.Equal(first, second) {
		t.Fatalf("session signing key was not persisted: %v", err)
	}
	info, err := os.Stat(filepath.Join(dir, "passkey-session.key"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatalf("signing key permissions = %o", info.Mode().Perm())
	}
}
