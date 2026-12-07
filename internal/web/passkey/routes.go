package passkey

import (
	"embed"
	"encoding/json"
	"errors"
	"html/template"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"gorm.io/gorm"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/logger"
	"github.com/mhsanaei/3x-ui/v3/internal/web/middleware"
	"github.com/mhsanaei/3x-ui/v3/internal/web/session"
	"github.com/mhsanaei/3x-ui/v3/internal/web/websocket"
)

//go:embed ui/*
var ui embed.FS

var page = template.Must(template.ParseFS(ui, "ui/page.html"))

func (s *Service) Register(g *gin.RouterGroup, clientIP func(*gin.Context) string) {
	g = g.Group("/passkeys", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
	})
	g.GET("/sign-in", s.servePage("sign-in"))
	g.GET("/enroll", s.servePage("enroll"))
	g.GET("/app.js", serveAsset("app.js", "text/javascript; charset=utf-8"))
	g.GET("/style.css", serveAsset("style.css", "text/css; charset=utf-8"))
	g.GET("/accounts", requireUserAdmin, s.listUsers)

	post := g.Group("", s.checkOrigin, middleware.MaxBodyBytes(64<<10), func(c *gin.Context) {
		if c.GetHeader(session.CSRFHeaderName) == "" {
			c.AbortWithStatus(http.StatusForbidden)
		}
	}, middleware.CSRFMiddleware(clientIP))
	post.POST("/invites", requireUserAdmin, s.createInvite)
	accountActions := post.Group("/accounts/:id", requireUserAdmin, requireEditableAccount)
	accountActions.POST("/role", s.setUserRole)
	accountActions.POST("/delete", s.deleteUser)
	post.POST("/accounts/:id/name", requireUserAdmin, requireRenamableAccount, s.renameUser)
	post.POST("/register/begin", s.limitCeremonies, s.beginRegistration)
	post.POST("/register/finish", s.finishRegistration)
	post.POST("/login/begin", s.limitCeremonies, s.beginLogin)
	post.POST("/login/finish", s.finishLogin)
}

func (s *Service) limitCeremonies(c *gin.Context) {
	if !s.ceremonies.Allow() {
		c.AbortWithStatus(http.StatusTooManyRequests)
	}
}

func (s *Service) servePage(mode string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if mode == "sign-in" && session.IsLogin(c) {
			c.Redirect(http.StatusSeeOther, s.basePath+"panel/")
			return
		}
		csrf, err := session.EnsureCSRFToken(c)
		if err != nil {
			serverError(c, err)
			return
		}
		c.Header("Content-Type", "text/html; charset=utf-8")
		if err := page.Execute(c.Writer, map[string]string{"Mode": mode, "Base": s.basePath, "CSRF": csrf}); err != nil {
			logger.Warning("passkey page:", err)
		}
	}
}

func serveAsset(name, contentType string) gin.HandlerFunc {
	data, err := ui.ReadFile("ui/" + name)
	if err != nil {
		panic(err)
	}
	return func(c *gin.Context) { c.Data(http.StatusOK, contentType, data) }
}

func (s *Service) checkOrigin(c *gin.Context) {
	if c.GetHeader("Origin") != s.origin {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	c.Next()
}

func requireUserAdmin(c *gin.Context) {
	if session.GetLoginUser(c) == nil || !session.PasskeyRole(c).CanManageUsers() {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	c.Next()
}

// requireRenamableAccount lets the owner rename themselves; nobody else may touch that account.
func requireRenamableAccount(c *gin.Context) {
	if c.Param("id") == OwnerID && session.PasskeyUserID(c) != OwnerID {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	c.Next()
}

func requireEditableAccount(c *gin.Context) {
	if c.Param("id") == OwnerID {
		c.AbortWithStatus(http.StatusForbidden)
		return
	}
	c.Next()
}

type account struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Role      model.PanelRole `json:"role"`
	Status    string          `json:"status"`
	Current   bool            `json:"current,omitempty"`
	ExpiresAt *time.Time      `json:"expiresAt,omitempty"`
}

func (s *Service) listUsers(c *gin.Context) {
	var users []model.PanelPasskey
	err := database.GetDB().Select("id", "name", "role", "expires_at", "credential_id").
		Where("credential_id IS NOT NULL OR expires_at > ?", time.Now().UTC()).Order("name, id").Find(&users).Error
	if err != nil {
		serverError(c, err)
		return
	}
	accounts := make([]account, 0, len(users))
	actor := session.PasskeyUserID(c)
	for _, user := range users {
		status := "active"
		if user.CredentialID == nil {
			status = "pending"
		}
		accounts = append(accounts, account{
			ID: user.ID, Name: user.Name, Role: user.EffectiveRole(), Status: status,
			Current: user.ID == actor, ExpiresAt: user.ExpiresAt,
		})
	}
	c.JSON(http.StatusOK, accounts)
}

func (s *Service) createInvite(c *gin.Context) {
	var request struct {
		Name string          `json:"name"`
		Role model.PanelRole `json:"role"`
	}
	if c.ShouldBindJSON(&request) != nil {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	name, ok := displayName(request.Name)
	if !ok {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	if request.Role == "" {
		request.Role = model.PanelRoleManager
	}
	if !request.Role.CanBeAssigned() {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	user, token, err := newInvite(database.GetDB(), name, request.Role, time.Now().UTC())
	if err != nil {
		serverError(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"url": s.enrollmentURL(token), "expiresAt": user.ExpiresAt})
}

func displayName(raw string) (string, bool) {
	name := strings.TrimSpace(raw)
	return name, name != "" && utf8.RuneCountInString(name) <= 100
}

func (s *Service) renameUser(c *gin.Context) {
	var request struct {
		Name string `json:"name"`
	}
	if c.ShouldBindJSON(&request) != nil {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	name, ok := displayName(request.Name)
	if !ok {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	result := database.GetDB().Model(&model.PanelPasskey{}).Where("id = ?", c.Param("id")).
		Update("name", name)
	finishAccountChange(c, result)
}

func (s *Service) setUserRole(c *gin.Context) {
	var request struct {
		Role model.PanelRole `json:"role"`
	}
	if c.ShouldBindJSON(&request) != nil || !request.Role.CanBeAssigned() {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	result := database.GetDB().Model(&model.PanelPasskey{}).Where("id = ?", c.Param("id")).
		Update("role", request.Role)
	finishAccountChange(c, result)
}

func (s *Service) deleteUser(c *gin.Context) {
	id := c.Param("id")
	result := database.GetDB().Where("id = ?", id).Delete(&model.PanelPasskey{})
	if result.Error == nil && result.RowsAffected > 0 {
		websocket.GetHub().DisconnectPasskey(id)
	}
	finishAccountChange(c, result)
}

func finishAccountChange(c *gin.Context, result *gorm.DB) {
	if result.Error != nil {
		serverError(c, result.Error)
		return
	}
	if result.RowsAffected == 0 {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Service) beginRegistration(c *gin.Context) {
	var request struct {
		Token string `json:"token"`
	}
	if c.ShouldBindJSON(&request) != nil || len(request.Token) != 43 {
		c.AbortWithStatus(http.StatusBadRequest)
		return
	}
	db, now, hash := database.GetDB(), time.Now().UTC(), digest(request.Token)
	var who identity
	if err := pendingUser(db, hash, now).First(&who.PanelPasskey).Error; err != nil {
		ceremonyError(c, err)
		return
	}
	options, data, err := s.webAuthn.BeginRegistration(&who, webauthn.WithResidentKeyRequirement(protocol.ResidentKeyRequirementRequired))
	if err != nil {
		serverError(c, err)
		return
	}
	s.begin(c, options, data, "register", who.ID, hash, now)
}

func (s *Service) beginLogin(c *gin.Context) {
	options, data, err := s.webAuthn.BeginDiscoverableLogin(webauthn.WithUserVerification(protocol.VerificationRequired))
	if err != nil {
		serverError(c, err)
		return
	}
	s.begin(c, options, data, "login", "", "", time.Now().UTC())
}

func (s *Service) begin(c *gin.Context, options any, data *webauthn.SessionData, purpose, userID, hash string, now time.Time) {
	id, err := storeChallenge(database.GetDB(), data, browserBinding(c), purpose, userID, hash, now)
	if err != nil {
		ceremonyError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"id": id, "options": options})
}

func browserBinding(c *gin.Context) string { return digest(c.GetHeader(session.CSRFHeaderName)) }

func finish(c *gin.Context, purpose string) (model.PanelPasskeyChallenge, webauthn.SessionData, bool) {
	row, data, err := takeChallenge(database.GetDB(), c.GetHeader("X-Passkey-Ceremony"), browserBinding(c), purpose, time.Now().UTC())
	if err != nil {
		ceremonyError(c, err)
	}
	return row, data, err == nil
}

func (s *Service) finishRegistration(c *gin.Context) {
	row, data, ok := finish(c, "register")
	if !ok {
		return
	}
	db := database.GetDB()
	var who identity
	err := pendingUser(db, row.TokenHash, time.Now().UTC()).Where("id = ?", row.UserID).First(&who.PanelPasskey).Error
	if err != nil {
		ceremonyError(c, err)
		return
	}
	credential, err := s.webAuthn.FinishRegistration(&who, data, c.Request)
	if err != nil {
		c.AbortWithStatus(http.StatusUnauthorized)
		return
	}
	if err := activate(db, who.ID, row.TokenHash, credential, time.Now().UTC()); err != nil {
		ceremonyError(c, err)
		return
	}
	if who.ID == OwnerID {
		if err := removeSetupFile(); err != nil {
			logger.Warning("remove used passkey setup URL:", err)
		}
	}
	s.signIn(c, who.ID)
}

func (s *Service) finishLogin(c *gin.Context) {
	_, data, ok := finish(c, "login")
	if !ok {
		return
	}
	db := database.GetDB()
	lookup := func(rawID, userHandle []byte) (webauthn.User, error) {
		var who identity
		if err := db.Where("id = ? AND credential_id = ?", string(userHandle), digest(string(rawID))).First(&who.PanelPasskey).Error; err != nil {
			return nil, err
		}
		var credential webauthn.Credential
		if err := json.Unmarshal(who.Credential, &credential); err != nil {
			return nil, err
		}
		who.credentials = []webauthn.Credential{credential}
		return &who, nil
	}
	user, credential, err := s.webAuthn.FinishPasskeyLogin(lookup, data, c.Request)
	if err != nil || credential.Authenticator.CloneWarning {
		c.AbortWithStatus(http.StatusUnauthorized)
		return
	}
	who := user.(*identity)
	encoded, err := json.Marshal(credential)
	if err != nil {
		serverError(c, err)
		return
	}
	result := db.Model(&model.PanelPasskey{}).Where("id = ? AND version = ?", who.ID, who.Version).
		Updates(map[string]any{"credential": encoded, "version": gorm.Expr("version + 1")})
	if err := requireOne(result); err != nil {
		ceremonyError(c, err)
		return
	}
	s.signIn(c, who.ID)
}

func (s *Service) signIn(c *gin.Context, id string) {
	// The upstream user is the shared panel workspace identity. Passkey users
	// have their own authentication record and cannot change that identity.
	var workspace model.User
	if err := database.GetDB().First(&workspace).Error; err != nil {
		serverError(c, err)
		return
	}
	if err := session.SetPasskeyLogin(c, &workspace, id); err != nil {
		serverError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func ceremonyError(c *gin.Context, err error) {
	if errors.Is(err, errUnavailable) || errors.Is(err, gorm.ErrRecordNotFound) {
		c.AbortWithStatus(http.StatusGone)
		return
	}
	serverError(c, err)
}

func serverError(c *gin.Context, err error) {
	logger.Warning("passkey:", err)
	c.AbortWithStatus(http.StatusInternalServerError)
}
