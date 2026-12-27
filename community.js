// ===== community.js - 青柠社区逻辑 =====
// 纯 localStorage 实现，不依赖 Supabase 数据库表

(function () {
    'use strict';

    // ===== 常量 =====
    var ADMIN_EMAIL = '3862242786@qq.com';
    var POSTS_KEY = 'qn_posts';
    var FOLLOWS_KEY = 'qn_follows';
    var NOTIFS_KEY = 'qn_notifications';
    var SEED_KEY = 'qn_community_seeded';

    // ===== 状态 =====
    var currentUser = null; // { email, username, avatar_url, bio }
    var currentPage = 'home';
    var composeImages = []; // Base64 图片数组
    var expandedComments = {}; // postId -> boolean
    window._composeCommentsEnabled = true; // 发帖时是否允许评论

    // ===== DOM 引用 =====
    var $ = function (sel) { return document.querySelector(sel); };
    var $$ = function (sel) { return document.querySelectorAll(sel); };

    // ===== 工具函数 =====
    function showToast(message, type) {
        type = type || 'info';
        var container = $('#toastContainer');
        var toast = document.createElement('div');
        toast.className = 'toast ' + type;
        toast.textContent = message;
        container.appendChild(toast);
        setTimeout(function () {
            toast.style.opacity = '0';
            toast.style.transition = 'opacity 0.3s';
            setTimeout(function () { toast.remove(); }, 300);
        }, 3000);
    }

    function getFirstLetter(str) {
        if (!str) return '?';
        return str.charAt(0).toUpperCase();
    }

    function formatDate(dateStr) {
        if (!dateStr) return '';
        var d = new Date(dateStr);
        var now = new Date();
        var diff = now - d;
        if (diff < 60000) return '刚刚';
        if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
        if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';

        // 判断是否是昨天
        var todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        var yesterdayStart = new Date(todayStart.getTime() - 86400000);
        if (d >= yesterdayStart && d < todayStart) {
            var hours = d.getHours();
            var minutes = String(d.getMinutes()).padStart(2, '0');
            return '昨天 ' + hours + ':' + minutes;
        }

        if (diff < 604800000) return Math.floor(diff / 86400000) + ' 天前';
        return d.getFullYear() + '-' +
            String(d.getMonth() + 1).padStart(2, '0') + '-' +
            String(d.getDate()).padStart(2, '0');
    }

    function generateId() {
        return Date.now().toString(36) + Math.random().toString(36).substr(2, 9);
    }

    // ===== localStorage 数据操作 =====
    function loadPosts() {
        try { return JSON.parse(localStorage.getItem(POSTS_KEY)) || []; }
        catch (e) { return []; }
    }
    function savePosts(posts) {
        try { localStorage.setItem(POSTS_KEY, JSON.stringify(posts)); }
        catch (e) { showToast('存储空间不足，请清理数据', 'error'); }
    }

    // ===== 云端数据（与青柠论坛共用 forum_posts / forum_comments） =====
    function loadLiked(email) {
        try { return JSON.parse(localStorage.getItem('qn_liked_' + email) || '{}') || {}; }
        catch (e) { return {}; }
    }
    function saveLiked(email, data) {
        try { localStorage.setItem('qn_liked_' + email, JSON.stringify(data)); } catch (e) { }
    }
    function isPostLiked(post) {
        if (!currentUser) return false;
        if (post._cloud) return !!loadLiked(currentUser.email)[post.id];
        return !!(post.likes && post.likes.indexOf(currentUser.email) !== -1);
    }
    function postLikeCount(post) {
        if (post._cloud) return post.likesCount || 0;
        return post.likes ? post.likes.length : 0;
    }
    function postCommentCount(post) {
        if (post.commentCount != null) return post.commentCount;
        return post.comments ? post.comments.length : 0;
    }
    function isCommentLiked(comment) {
        if (!currentUser) return false;
        if (comment._cloud) return !!loadLiked(currentUser.email)['c' + comment.id];
        return !!(comment.likes && comment.likes.indexOf(currentUser.email) !== -1);
    }
    function commentLikeCount(comment) {
        if (comment._cloud) return comment.likesCount || 0;
        return comment.likes ? comment.likes.length : 0;
    }
    function mapCloudPost(p, comments) {
        var text = p.content || '';
        var display = text;
        if (p.title && text.indexOf(p.title) !== 0) {
            display = p.title + '\n' + text;
        }
        // 从正文中提取图片链接，交给图片网格渲染
        var images = [];
        display = display.replace(/!\[[^\]]*\]\((https?:[^)]+)\)/g, function (m, url) {
            images.push(url);
            return '';
        }).replace(/\n{3,}/g, '\n\n').trim();
        return {
            id: String(p.id),
            author_email: p.author_email || '',
            author_name: p.author_name || '',
            title: p.title || '',
            content: display,
            images: images,
            created_at: p.created_at,
            likesCount: p.likes || 0,
            commentCount: p.comment_count || 0,
            comments: comments || [],
            comments_enabled: true,
            _cloud: true
        };
    }
    function mapCloudComment(c) {
        return {
            id: String(c.id),
            author_email: c.author_email || '',
            author_name: c.author_name || '',
            content: c.content || '',
            created_at: c.created_at,
            likesCount: c.likes || 0,
            _cloud: true
        };
    }
    // 从云端拉取帖子/评论/资料，写入本地缓存后重新渲染
    async function syncPostsFromCloud() {
        if (!window.QNCloud) return false;
        try {
            var ready = await QNCloud.waitClient();
            if (!ready) return false;
            // 每次同步都强制刷新资料，别人改了头像/昵称这里也能马上看到
            try { await QNCloud.getProfiles(true); } catch (e) { }

            var postsRes = await supabaseClient.from('forum_posts').select('*').order('created_at', { ascending: false }).limit(50);
            if (postsRes.error) {
                console.warn('[社区] 加载帖子失败', postsRes.error);
                return false;
            }
            var commentsRes = await supabaseClient.from('forum_comments').select('*').order('created_at', { ascending: true }).limit(500);
            var byPost = {};
            (commentsRes.data || []).forEach(function (c) {
                var key = String(c.post_id);
                if (!byPost[key]) byPost[key] = [];
                byPost[key].push(mapCloudComment(c));
            });
            var mapped = (postsRes.data || []).map(function (p) {
                return mapCloudPost(p, byPost[String(p.id)] || []);
            });
            savePosts(mapped);
            return true;
        } catch (e) {
            console.warn('[社区] 云端同步异常', e);
            return false;
        }
    }
    function loadFollows() {
        try { return JSON.parse(localStorage.getItem(FOLLOWS_KEY)) || []; }
        catch (e) { return []; }
    }
    function saveFollows(follows) {
        localStorage.setItem(FOLLOWS_KEY, JSON.stringify(follows));
    }
    function loadNotifications() {
        try { return JSON.parse(localStorage.getItem(NOTIFS_KEY)) || []; }
        catch (e) { return []; }
    }
    function saveNotifications(notifs) {
        localStorage.setItem(NOTIFS_KEY, JSON.stringify(notifs));
    }

    function loadProfile(email) {
        try { return JSON.parse(localStorage.getItem('qn_profile_' + email)); }
        catch (e) { return null; }
    }

    // 获取所有已注册用户（从 localStorage 中的 profile 数据推断）
    function getAllUsers() {
        var users = [];
        for (var i = 0; i < localStorage.length; i++) {
            var key = localStorage.key(i);
            if (key && key.indexOf('qn_profile_') === 0) {
                try {
                    var profile = JSON.parse(localStorage.getItem(key));
                    if (profile && profile.email) {
                        users.push(profile);
                    }
                } catch (e) { /* skip */ }
            }
        }
        // 确保管理员在列表中
        var hasAdmin = users.some(function (u) { return u.email === ADMIN_EMAIL; });
        if (!hasAdmin) {
            users.push({
                email: ADMIN_EMAIL,
                username: '青柠站长',
                bio: '青柠社区创始人',
                avatar_url: '',
                created_at: '2024-01-01T00:00:00.000Z'
            });
        }
        return users;
    }

    function getUserProfile(email) {
        var profile = loadProfile(email);
        var fallback = {
            email: email,
            username: email.split('@')[0],
            bio: '',
            avatar_url: '',
            created_at: new Date().toISOString()
        };
        var result = profile || fallback;
        // 合并云端资料，保证社区与论坛头像/昵称一致
        if (window.QNCloud) {
            var cloud = QNCloud.cachedProfile(email);
            if (cloud && (cloud.username || cloud.avatar_url)) {
                result.username = cloud.username || result.username;
                result.avatar_url = cloud.avatar_url || result.avatar_url;
            }
        }
        return result;
    }

    // 当前用户是否被封禁（基于云端资料缓存）
    function isCurrentUserBanned() {
        if (!currentUser) return false;
        if (window.QNCloud && typeof QNCloud.banInfo === 'function') {
            return !!QNCloud.banInfo(currentUser.email);
        }
        return false;
    }

    // 邀请码访客（仅浏览，不可发布/评论/关注）
    function isInviteGuest() {
        try { return localStorage.getItem('qn_invite_guest') === 'true'; } catch (e) { return false; }
    }

    // ===== 渲染头像 =====
    function renderAvatar(container, profile, size) {
        size = size || 42;
        container.style.width = size + 'px';
        container.style.height = size + 'px';
        container.style.borderRadius = '50%';
        container.style.display = 'flex';
        container.style.alignItems = 'center';
        container.style.justifyContent = 'center';
        container.style.overflow = 'hidden';
        container.style.flexShrink = '0';
        container.style.color = '#fff';
        container.style.fontWeight = '700';
        container.style.fontSize = Math.round(size * 0.38) + 'px';

        if (profile && profile.avatar_url) {
            container.style.background = 'transparent';
            container.innerHTML = '<img src="' + profile.avatar_url + '" style="width:100%;height:100%;object-fit:cover;border-radius:50%;" alt="头像">';
        } else {
            // 根据邮箱生成颜色
            var colors = [
                'linear-gradient(135deg, #22c55e, #16a34a)',
                'linear-gradient(135deg, #3b82f6, #6366f1)',
                'linear-gradient(135deg, #f59e0b, #ef4444)',
                'linear-gradient(135deg, #8b5cf6, #a855f7)',
                'linear-gradient(135deg, #ec4899, #f43f5e)',
                'linear-gradient(135deg, #06b6d4, #0ea5e9)',
                'linear-gradient(135deg, #14b8a6, #10b981)'
            ];
            var hash = 0;
            var email = profile ? profile.email || '' : '';
            for (var i = 0; i < email.length; i++) {
                hash = email.charCodeAt(i) + ((hash << 5) - hash);
            }
            var colorIndex = Math.abs(hash) % colors.length;
            container.style.background = colors[colorIndex];

            // 系统管理员显示 SVG 图标
            if (email === ADMIN_EMAIL) {
                container.innerHTML = '<svg width="' + Math.round(size * 0.45) + '" height="' + Math.round(size * 0.45) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
            } else {
                var letter = (profile && profile.username) ? getFirstLetter(profile.username) : '?';
                container.textContent = letter;
            }
        }
    }

    // ===== 预置数据 =====
    function seedData() {
        if (localStorage.getItem(SEED_KEY)) return;

        var now = new Date().toISOString();
        var posts = [
            {
                id: generateId(),
                author_email: ADMIN_EMAIL,
                content: '欢迎来到青柠社区！在这里你可以分享你的想法、交流技术、结交朋友。让我们一起打造一个温暖的社区！',
                images: [],
                created_at: new Date(Date.now() - 86400000 * 3).toISOString(),
                likes: [],
                comments: [
                    {
                        id: generateId(),
                        author_email: ADMIN_EMAIL,
                        content: '期待大家的精彩分享~',
                        created_at: new Date(Date.now() - 86400000 * 2).toISOString(),
                        likes: []
                    }
                ]
            },
            {
                id: generateId(),
                author_email: ADMIN_EMAIL,
                content: '青柠社区正式上线啦！\n\n功能包括：\n- 发帖分享\n- 点赞评论\n- 关注用户\n- 发现热门内容\n\n快来体验吧！',
                images: [],
                created_at: new Date(Date.now() - 86400000 * 2).toISOString(),
                likes: ['test@example.com'],
                comments: []
            },
            {
                id: generateId(),
                author_email: ADMIN_EMAIL,
                content: '今天天气真不错，适合写代码。分享一下最近在做的项目 -- 青柠网盘，支持文件上传下载、在线预览，欢迎大家使用！',
                images: [],
                created_at: new Date(Date.now() - 86400000).toISOString(),
                likes: [],
                comments: [
                    {
                        id: generateId(),
                        author_email: ADMIN_EMAIL,
                        content: '青柠网盘真的很好用！',
                        created_at: new Date(Date.now() - 3600000 * 12).toISOString(),
                        likes: []
                    },
                    {
                        id: generateId(),
                        author_email: ADMIN_EMAIL,
                        content: '支持一下！',
                        created_at: new Date(Date.now() - 3600000 * 6).toISOString(),
                        likes: []
                    }
                ]
            }
        ];

        savePosts(posts);
        localStorage.setItem(SEED_KEY, 'true');
    }

    // ===== 登录检测 =====
    function checkAuth() {
        var loggedIn = localStorage.getItem('qn_logged_in');
        var email = localStorage.getItem('qn_user_email');

        if (loggedIn === 'true' && email) {
            currentUser = getUserProfile(email);
            currentUser.email = email;
            showLoggedInUI();
            return true;
        } else {
            currentUser = null;
            showLoggedOutUI();
            return false;
        }
    }

    function showLoggedInUI() {
        var loginPrompt = $('#loginPrompt');
        if (loginPrompt) loginPrompt.style.display = 'none';
        var composeBox = $('#composeBox');
        if (composeBox) composeBox.classList.remove('hidden');
        var tabsBar = $('#tabsBar');
        if (tabsBar) tabsBar.style.display = 'flex';
        var navLoginBtn = $('#navLoginBtn');
        if (navLoginBtn) navLoginBtn.style.display = 'none';
        var navPostBtn = $('#navPostBtn');
        if (navPostBtn) navPostBtn.style.display = '';
        var navAvatar = $('#navAvatar');
        if (navAvatar) navAvatar.style.display = 'flex';
        var sidebarCard = $('#sidebarCard');
        if (sidebarCard) sidebarCard.style.display = 'block';

        // 渲染导航头像
        renderAvatar($('#navAvatar'), currentUser, 36);
        $('#navAvatar').setAttribute('href', 'profile.html');

        // 渲染发帖框头像
        renderAvatar($('#composeAvatar'), currentUser, 44);

        // 渲染侧边栏
        renderSidebar();
    }

    function showLoggedOutUI() {
        var loginPrompt = $('#loginPrompt');
        if (loginPrompt) loginPrompt.style.display = 'block';
        var composeBox = $('#composeBox');
        if (composeBox) composeBox.classList.add('hidden');
        // 标签栏保留可见，允许未登录用户切换标签浏览
        var tabsBar = $('#tabsBar');
        if (tabsBar) tabsBar.style.display = 'flex';
        var navLoginBtn = $('#navLoginBtn');
        if (navLoginBtn) navLoginBtn.style.display = '';
        var navPostBtn = $('#navPostBtn');
        if (navPostBtn) navPostBtn.style.display = 'none';
        var navAvatar = $('#navAvatar');
        if (navAvatar) navAvatar.style.display = 'none';
        var sidebarCard = $('#sidebarCard');
        if (sidebarCard) sidebarCard.style.display = 'none';
    }

    // ===== 渲染侧边栏 =====
    function renderSidebar() {
        if (!currentUser) return;

        renderAvatar($('#sidebarAvatar'), currentUser, 80);
        $('#sidebarName').textContent = currentUser.username || currentUser.email.split('@')[0];
        $('#sidebarEmail').textContent = currentUser.email;
        $('#sidebarBio').textContent = currentUser.bio || '这个人很懒，什么都没写~';

        var posts = loadPosts();
        var myPosts = posts.filter(function (p) { return p.author_email === currentUser.email; });
        var follows = loadFollows();
        var followingCount = follows.filter(function (f) { return f.follower_email === currentUser.email; }).length;
        var followerCount = follows.filter(function (f) { return f.following_email === currentUser.email; }).length;

        $('#sidebarPostCount').textContent = myPosts.length;
        $('#sidebarFollowingCount').textContent = followingCount;
        $('#sidebarFollowerCount').textContent = followerCount;
    }

    // ===== 发帖 =====
    window.publishPost = async function () {
        if (!currentUser) {
            showToast('请先登录', 'error');
            return;
        }
        if (isCurrentUserBanned()) {
            showToast('你的账号已被封禁，无法发布内容', 'error');
            return;
        }
        if (isInviteGuest()) {
            showToast('访客模式仅可浏览内容，如需发布请注册登录', 'info');
            return;
        }

        var input = $('#composeInput');
        var content = input.value.trim();
        if (!content && composeImages.length === 0) {
            showToast('请输入内容或上传图片', 'error');
            return;
        }

        var publishBtn = $('#composePublishBtn');
        if (publishBtn) { publishBtn.disabled = true; publishBtn.textContent = '发布中...'; }

        try {
            // 图片上传到云端，正文以 Markdown 图片链接保存，换设备也能看到
            var imageUrls = [];
            for (var i = 0; i < composeImages.length; i++) {
                var src = composeImages[i];
                if (window.QNCloud && /^data:/i.test(src)) {
                    var uploaded = await QNCloud.uploadWorkImage(currentUser.email, src);
                    if (uploaded) src = uploaded;
                }
                imageUrls.push(src);
            }
            var finalContent = content;
            if (imageUrls.length > 0) {
                finalContent += (finalContent ? '\n\n' : '') + imageUrls.map(function (u) {
                    return '![图片](' + u + ')';
                }).join('\n');
            }

            var authorName = currentUser.username || currentUser.email.split('@')[0];
            if (window.QNCloud) {
                try {
                    var cp = await QNCloud.getProfile(currentUser.email);
                    if (cp && cp.username) authorName = cp.username;
                } catch (e) { }
            }

            var firstLine = (content.split('\n')[0] || content || '社区动态').trim().substring(0, 60);
            if (firstLine.length < 3) firstLine = '社区动态';

            if (window.QNCloud && supabaseClient) {
                var isAdmin = currentUser.email === ADMIN_EMAIL;
                var insertRes = await supabaseClient.from('forum_posts').insert({
                    title: firstLine,
                    content: finalContent,
                    category: 'discuss',
                    author_email: currentUser.email,
                    author_name: authorName,
                    author_avatar_color: 'linear-gradient(135deg, #22c55e, #16a34a)',
                    is_official: isAdmin,
                    is_sticky: false,
                    likes: 0,
                    comment_count: 0
                }).select();
                if (insertRes.error) throw insertRes.error;
            } else {
                // 离线降级：仅存本机
                var posts = loadPosts();
                posts.unshift({
                    id: generateId(),
                    author_email: currentUser.email,
                    content: finalContent,
                    images: imageUrls,
                    created_at: new Date().toISOString(),
                    likes: [],
                    comments: [],
                    comments_enabled: true
                });
                savePosts(posts);
            }

            // 清空输入
            input.value = '';
            composeImages = [];
            window._composeCommentsEnabled = true;
            var commentToggle = document.getElementById('composeCommentToggle');
            if (commentToggle) { commentToggle.style.color = '#22c55e'; commentToggle.title = '允许评论'; }
            $('#composeImagesPreview').innerHTML = '';

            showToast('发布成功', 'success');

            // 从云端重新拉取，社区和论坛显示同一批帖子
            if (window.QNCloud) await syncPostsFromCloud();
            renderFeed();
            renderSidebar();
        } catch (err) {
            console.error('发布失败:', err);
            showToast('发布失败，请稍后重试', 'error');
        } finally {
            if (publishBtn) { publishBtn.disabled = false; publishBtn.textContent = '发布'; }
        }
    };

    // 监听输入框变化
    function initComposeListeners() {
        var input = $('#composeInput');
        input.addEventListener('input', function () {
            var hasContent = input.value.trim().length > 0 || composeImages.length > 0;
            $('#composePublishBtn').disabled = !hasContent;
        });

        // Ctrl+Enter 发布
        input.addEventListener('keydown', function (e) {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                window.publishPost();
            }
        });
    }

    // ===== 图片上传 =====
    window.triggerImageUpload = function () {
        $('#composeImageInput').click();
    };

    window.handleImageSelect = function (e) {
        var files = e.target.files;
        if (!files || files.length === 0) return;

        var remaining = 9 - composeImages.length;
        if (remaining <= 0) {
            showToast('最多上传9张图片', 'error');
            return;
        }

        var toProcess = Math.min(files.length, remaining);
        var processed = 0;

        for (var i = 0; i < toProcess; i++) {
            (function (file) {
                compressImage(file, 800, function (base64) {
                    composeImages.push(base64);
                    processed++;
                    if (processed === toProcess) {
                        renderComposeImages();
                        $('#composePublishBtn').disabled = false;
                    }
                });
            })(files[i]);
        }

        // 清空 input 以便重复选择
        e.target.value = '';
    };

    function compressImage(file, maxSize, callback) {
        var reader = new FileReader();
        reader.onload = function (e) {
            var img = new Image();
            img.onload = function () {
                var canvas = document.createElement('canvas');
                var w = img.width;
                var h = img.height;

                if (w > maxSize || h > maxSize) {
                    if (w > h) {
                        h = Math.round(h * maxSize / w);
                        w = maxSize;
                    } else {
                        w = Math.round(w * maxSize / h);
                        h = maxSize;
                    }
                }

                canvas.width = w;
                canvas.height = h;
                var ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, w, h);
                callback(canvas.toDataURL('image/jpeg', 0.7));
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    }

    function renderComposeImages() {
        var container = $('#composeImagesPreview');
        container.innerHTML = '';
        composeImages.forEach(function (src, idx) {
            var div = document.createElement('div');
            div.className = 'img-item';
            div.innerHTML = '<img src="' + src + '" alt="预览">' +
                '<button class="img-remove" onclick="removeComposeImage(' + idx + ')">&times;</button>';
            container.appendChild(div);
        });
    }

    window.removeComposeImage = function (idx) {
        composeImages.splice(idx, 1);
        renderComposeImages();
        if (composeImages.length === 0 && !$('#composeInput').value.trim()) {
            $('#composePublishBtn').disabled = true;
        }
    };

    // ===== 渲染信息流 =====
    function renderFeed() {
        var posts = loadPosts();
        var container = $('#homeFeed');

        // 保留刷新指示器
        var indicator = $('#pullRefreshIndicator');
        container.innerHTML = '';
        container.appendChild(indicator);

        if (posts.length === 0) {
            container.innerHTML += '<div class="empty-state">' +
                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
                '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>' +
                '<p>暂无帖子，快来发布第一条吧！</p></div>';
            return;
        }

        // 按时间倒序
        posts.sort(function (a, b) { return new Date(b.created_at) - new Date(a.created_at); });

        posts.forEach(function (post) {
            container.appendChild(createPostCard(post));
        });
    }

    function createPostCard(post) {
        var card = document.createElement('div');
        card.className = 'post-card';
        card.id = 'post-' + post.id;

        var author = getUserProfile(post.author_email);
        var isOwn = currentUser && currentUser.email === post.author_email;
        var follows = loadFollows();
        var isFollowing = currentUser && follows.some(function (f) {
            return f.follower_email === currentUser.email && f.following_email === post.author_email;
        });
        var isLiked = isPostLiked(post);

        // 头部
        var headerHTML = '<div class="post-header">' +
            '<div class="post-header-left">' +
            '<div class="post-avatar" data-email="' + post.author_email + '" onclick="viewProfile(\'' + post.author_email + '\')"></div>' +
            '<div class="post-user-info">' +
            '<span class="post-username" onclick="viewProfile(\'' + post.author_email + '\')">' +
            escapeHtml(author.username || post.author_email.split('@')[0]) +
            (post.author_email === ADMIN_EMAIL ? ' <span style="color:#22c55e;font-size:12px;">&#9733;站长</span>' : '') +
            '</span>' +
            '<span class="post-time">' + formatDate(post.created_at) + '</span>' +
            '</div></div>';

        if (!isOwn && currentUser) {
            headerHTML += '<button class="follow-btn ' + (isFollowing ? 'following' : '') + '" ' +
                'onclick="toggleFollow(\'' + post.author_email + '\', this)">' +
                (isFollowing ? '已关注' : '关注') + '</button>';
        }
        headerHTML += '</div>';

        // 内容（超过5行自动折叠）
        var contentHTML = '';
        if (post.content) {
            var lines = post.content.split('\n');
            var needsCollapse = lines.length > 5;
            var collapseClass = needsCollapse ? ' collapsed' : '';
            contentHTML = '<div class="post-content' + collapseClass + '" id="postContent-' + post.id + '">' + escapeHtml(post.content) + '</div>';
            if (needsCollapse) {
                contentHTML += '<button class="post-expand-btn" onclick="togglePostExpand(\'' + post.id + '\', this)">展开全文</button>';
            }
        }

        // 图片
        var imagesHTML = '';
        if (post.images && post.images.length > 0) {
            var gridClass = 'grid-' + Math.min(post.images.length, 3);
            imagesHTML = '<div class="post-images ' + gridClass + '">';
            post.images.forEach(function (src) {
                imagesHTML += '<img src="' + src + '" onclick="previewImage(this.src)" alt="帖子图片">';
            });
            imagesHTML += '</div>';
        }

        // 操作栏
        var likeCount = postLikeCount(post);
        var commentCount = postCommentCount(post);
        var commentsEnabled = post.comments_enabled !== false;
        var actionsHTML = '<div class="post-actions">' +
            '<button class="post-action-btn ' + (isLiked ? 'liked' : '') + '" onclick="toggleLike(\'' + post.id + '\', this)">' +
            '<svg viewBox="0 0 24 24" fill="' + (isLiked ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>' +
            '<span>' + likeCount + '</span></button>' +
            '<button class="post-action-btn' + (!commentsEnabled ? ' disabled' : '') + '" ' +
            (commentsEnabled ? 'onclick="toggleComments(\'' + post.id + '\')"' : '') + '>' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' +
            (!commentsEnabled ? '<line x1="3" y1="3" x2="21" y2="21"/>' : '') +
            '</svg>' +
            '<span>' + (commentsEnabled ? commentCount : '') + '</span></button>' +
            (isOwn ? '<button class="post-action-btn" title="' + (commentsEnabled ? '关闭评论' : '开启评论') + '" onclick="toggleCommentsEnabled(\'' + post.id + '\', this)">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' +
            (commentsEnabled ? '' : '<line x1="3" y1="3" x2="21" y2="21"/>') +
            '</svg>' +
            '<span>' + (commentsEnabled ? '评论开' : '评论关') + '</span></button>' : '') +
            '<button class="post-action-btn" onclick="sharePost(\'' + post.id + '\')">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
            '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>' +
            '<line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/>' +
            '<line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>' +
            '<span>分享</span></button>' +
            '</div>';

        // 评论区
        var commentsHTML = '<div class="comments-section" id="comments-' + post.id + '">';

        // 评论关闭提示 - 直接显示在评论区位置
        if (!commentsEnabled) {
            commentsHTML += '<div class="comments-closed-notice">' +
                '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                '<circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>' +
                '作者已关闭评论</div>';
        }

        if (commentsEnabled && commentCount > 0) {
            // 预览前2条
            var previewCount = Math.min(2, commentCount);
            var previewText = '';
            for (var i = 0; i < previewCount; i++) {
                var c = post.comments[i];
                if (!c) break;
                var cp = getUserProfile(c.author_email);
                previewText += cp.username || c.author_email.split('@')[0];
                previewText += '：' + c.content.substring(0, 30);
                if (c.content.length > 30) previewText += '...';
                if (i < previewCount - 1) previewText += '  ';
            }
            if (commentCount > 2) {
                previewText = previewText + ' 等' + commentCount + '条评论';
            }
            commentsHTML += '<div class="comment-preview" onclick="toggleComments(\'' + post.id + '\')">' + escapeHtml(previewText) + '</div>';
        }

        // 评论列表
        commentsHTML += '<div class="comments-list" id="commentsList-' + post.id + '" style="display:none;">';
        if (commentsEnabled && post.comments) {
            post.comments.forEach(function (c) {
                var cAuthor = getUserProfile(c.author_email);
                var cLiked = isCommentLiked(c);
                commentsHTML += '<div class="comment-item">' +
                    '<div class="comment-avatar" data-email="' + c.author_email + '"></div>' +
                    '<div class="comment-body">' +
                    '<div class="comment-meta">' +
                    '<span class="comment-author" onclick="viewProfile(\'' + c.author_email + '\')">' +
                    escapeHtml(cAuthor.username || c.author_email.split('@')[0]) + '</span>' +
                    '<span class="comment-time">' + formatDate(c.created_at) + '</span>' +
                    '</div>' +
                    '<div class="comment-text">' + escapeHtml(c.content) + '</div>' +
                    '<button class="comment-like-btn ' + (cLiked ? 'liked' : '') + '" ' +
                    'onclick="toggleCommentLike(\'' + post.id + '\', \'' + c.id + '\', this)">' +
                    '<svg width="14" height="14" viewBox="0 0 24 24" fill="' + (cLiked ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="2">' +
                    '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>' +
                    '<span>' + commentLikeCount(c) + '</span></button>' +
                    '</div></div>';
            });
        }
        commentsHTML += '</div>';

        // 评论输入框（仅评论开启且已登录时显示）
        if (commentsEnabled && currentUser) {
            commentsHTML += '<div class="comment-input-row" id="commentInputRow-' + post.id + '" style="display:none;">' +
                '<input class="comment-input" id="commentInput-' + post.id + '" placeholder="写评论..." ' +
                'onkeydown="handleCommentKeydown(event, \'' + post.id + '\')">' +
                '<button class="comment-send-btn" onclick="submitComment(\'' + post.id + '\')">' +
                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>' +
                '</button></div>';
        }

        commentsHTML += '</div>';

        card.innerHTML = headerHTML + contentHTML + imagesHTML + actionsHTML + commentsHTML;

        // 渲染卡片内的头像
        setTimeout(function () {
            var avatarEl = card.querySelector('.post-avatar');
            if (avatarEl) renderAvatar(avatarEl, author, 42);
            var commentAvatars = card.querySelectorAll('.comment-avatar');
            commentAvatars.forEach(function (el) {
                var email = el.getAttribute('data-email');
                renderAvatar(el, getUserProfile(email), 32);
            });
        }, 0);

        return card;
    }

    function escapeHtml(str) {
        if (!str) return '';
        var div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    // ===== 点赞 =====
    window.toggleLike = async function (postId, btn) {
        if (!currentUser) {
            showToast('请先登录', 'error');
            return;
        }

        var posts = loadPosts();
        var post = posts.find(function (p) { return String(p.id) === String(postId); });
        if (!post) return;

        var liked = loadLiked(currentUser.email);
        var wasLiked = post._cloud ? !!liked[postId] : (post.likes && post.likes.indexOf(currentUser.email) !== -1);

        if (post._cloud) {
            var newCount = Math.max(0, (post.likesCount || 0) + (wasLiked ? -1 : 1));
            if (wasLiked) delete liked[postId]; else liked[postId] = true;
            saveLiked(currentUser.email, liked);
            post.likesCount = newCount;
            savePosts(posts);

            btn.classList.toggle('liked', !wasLiked);
            btn.querySelector('svg').setAttribute('fill', wasLiked ? 'none' : 'currentColor');
            btn.querySelector('span').textContent = newCount;

            try {
                await supabaseClient.from('forum_posts').update({ likes: newCount }).eq('id', Number(postId));
            } catch (e) {
                console.warn('[社区] 点赞同步失败', e);
                showToast('点赞已记录，云端同步失败', 'error');
            }
            return;
        }

        if (!post.likes) post.likes = [];
        var idx = post.likes.indexOf(currentUser.email);

        if (idx === -1) {
            post.likes.push(currentUser.email);
            btn.classList.add('liked');
            btn.querySelector('svg').setAttribute('fill', 'currentColor');
            if (post.author_email !== currentUser.email) {
                addNotification('like', currentUser.email, postId);
            }
        } else {
            post.likes.splice(idx, 1);
            btn.classList.remove('liked');
            btn.querySelector('svg').setAttribute('fill', 'none');
        }

        btn.querySelector('span').textContent = post.likes.length;
        savePosts(posts);
    };

    // ===== 评论 =====
    window.toggleComments = function (postId) {
        if (!currentUser) {
            showToast('请先登录', 'error');
            return;
        }

        // 检查评论是否开启
        var posts = loadPosts();
        var post = posts.find(function (p) { return String(p.id) === String(postId); });
        if (post && post.comments_enabled === false) {
            showToast('该帖子的评论已关闭', 'info');
            return;
        }

        var section = document.getElementById('comments-' + postId);
        var list = document.getElementById('commentsList-' + postId);
        var inputRow = document.getElementById('commentInputRow-' + postId);

        if (!section) return;

        if (section.classList.contains('open')) {
            section.classList.remove('open');
            if (list) list.style.display = 'none';
            if (inputRow) inputRow.style.display = 'none';
            expandedComments[postId] = false;
        } else {
            section.classList.add('open');
            if (list) list.style.display = 'block';
            if (inputRow) inputRow.style.display = 'flex';
            expandedComments[postId] = true;
            // 聚焦输入框
            setTimeout(function () {
                var input = document.getElementById('commentInput-' + postId);
                if (input) input.focus();
            }, 100);
        }
    };

    window.handleCommentKeydown = function (e, postId) {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            window.submitComment(postId);
        }
    };

    window.submitComment = async function (postId) {
        if (!currentUser) {
            showToast('请先登录', 'error');
            return;
        }
        if (isCurrentUserBanned()) {
            showToast('你的账号已被封禁，无法评论', 'error');
            return;
        }
        if (isInviteGuest()) {
            showToast('访客模式仅可浏览内容，如需评论请注册登录', 'info');
            return;
        }

        var posts = loadPosts();
        var post = posts.find(function (p) { return String(p.id) === String(postId); });
        if (!post) return;

        if (post.comments_enabled === false) {
            showToast('该帖子的评论已关闭', 'info');
            return;
        }

        var input = document.getElementById('commentInput-' + postId);
        if (!input) return;
        var content = input.value.trim();
        if (!content) return;

        var authorName = currentUser.username || currentUser.email.split('@')[0];
        if (window.QNCloud) {
            try {
                var cp = await QNCloud.getProfile(currentUser.email);
                if (cp && cp.username) authorName = cp.username;
            } catch (e) { }
        }

        if (post._cloud) {
            try {
                var insertRes = await supabaseClient.from('forum_comments').insert({
                    post_id: Number(postId),
                    author_email: currentUser.email,
                    author_name: authorName,
                    content: content,
                    likes: 0
                });
                if (insertRes.error) throw insertRes.error;
                var newCount = (post.commentCount || 0) + 1;
                await supabaseClient.from('forum_posts').update({ comment_count: newCount }).eq('id', Number(postId));
                post.commentCount = newCount;
                savePosts(posts);
            } catch (err) {
                console.error('评论同步失败:', err);
                showToast('评论失败，请稍后重试', 'error');
                return;
            }
        } else {
            if (!post.comments) post.comments = [];
            post.comments.push({
                id: generateId(),
                author_email: currentUser.email,
                content: content,
                created_at: new Date().toISOString(),
                likes: []
            });
            savePosts(posts);
        }

        input.value = '';

        if (post.author_email !== currentUser.email) {
            addNotification('comment', currentUser.email, postId);
        }

        showToast('评论成功', 'success');

        // 云端评论写入后重新同步，保证论坛详情页也能看到
        if (post._cloud && window.QNCloud) {
            await syncPostsFromCloud();
            renderFeed();
            setTimeout(function () {
                var section = document.getElementById('comments-' + postId);
                var list = document.getElementById('commentsList-' + postId);
                var inputRow = document.getElementById('commentInputRow-' + postId);
                if (section) section.classList.add('open');
                if (list) list.style.display = 'block';
                if (inputRow) inputRow.style.display = 'flex';
            }, 100);
            return;
        }

        // 重新渲染该帖子
        var card = document.getElementById('post-' + postId);
        if (card) {
            var newCard = createPostCard(post);
            card.replaceWith(newCard);
            // 保持评论区展开
            setTimeout(function () {
                var section = document.getElementById('comments-' + postId);
                var list = document.getElementById('commentsList-' + postId);
                var inputRow = document.getElementById('commentInputRow-' + postId);
                if (section) section.classList.add('open');
                if (list) list.style.display = 'block';
                if (inputRow) inputRow.style.display = 'flex';
            }, 50);
        }

        // 更新操作栏评论数
        renderFeed();
    };

    // ===== 评论点赞 =====
    window.toggleCommentLike = async function (postId, commentId, btn) {
        if (!currentUser) {
            showToast('请先登录', 'error');
            return;
        }

        var posts = loadPosts();
        var post = posts.find(function (p) { return String(p.id) === String(postId); });
        if (!post || !post.comments) return;

        var comment = post.comments.find(function (c) { return String(c.id) === String(commentId); });
        if (!comment) return;

        if (comment._cloud) {
            var liked = loadLiked(currentUser.email);
            var key = 'c' + commentId;
            var wasLiked = !!liked[key];
            var newCount = Math.max(0, (comment.likesCount || 0) + (wasLiked ? -1 : 1));
            if (wasLiked) delete liked[key]; else liked[key] = true;
            saveLiked(currentUser.email, liked);
            comment.likesCount = newCount;
            savePosts(posts);

            btn.classList.toggle('liked', !wasLiked);
            btn.querySelector('svg').setAttribute('fill', wasLiked ? 'none' : 'currentColor');
            btn.querySelector('span').textContent = newCount;

            try {
                await supabaseClient.from('forum_comments').update({ likes: newCount }).eq('id', Number(commentId));
            } catch (e) {
                console.warn('[社区] 评论点赞同步失败', e);
            }
            return;
        }

        if (!comment.likes) comment.likes = [];
        var idx = comment.likes.indexOf(currentUser.email);

        if (idx === -1) {
            comment.likes.push(currentUser.email);
            btn.classList.add('liked');
            btn.querySelector('svg').setAttribute('fill', 'currentColor');
        } else {
            comment.likes.splice(idx, 1);
            btn.classList.remove('liked');
            btn.querySelector('svg').setAttribute('fill', 'none');
        }

        btn.querySelector('span').textContent = comment.likes.length;
        savePosts(posts);
    };

    // ===== 关注/取关 =====
    window.toggleFollow = function (targetEmail, btn) {
        if (!currentUser) {
            showToast('请先登录', 'error');
            return;
        }
        if (isCurrentUserBanned()) {
            showToast('你的账号已被封禁，无法关注用户', 'error');
            return;
        }
        if (isInviteGuest()) {
            showToast('访客模式仅可浏览内容，如需关注请注册登录', 'info');
            return;
        }

        if (targetEmail === currentUser.email) return;

        var follows = loadFollows();
        var existIdx = -1;
        for (var i = 0; i < follows.length; i++) {
            if (follows[i].follower_email === currentUser.email && follows[i].following_email === targetEmail) {
                existIdx = i;
                break;
            }
        }

        if (existIdx === -1) {
            // 关注
            follows.push({
                follower_email: currentUser.email,
                following_email: targetEmail,
                created_at: new Date().toISOString()
            });
            btn.classList.add('following');
            btn.textContent = '已关注';
            showToast('关注成功', 'success');
            // 添加通知
            addNotification('follow', currentUser.email, null);
        } else {
            // 取关
            follows.splice(existIdx, 1);
            btn.classList.remove('following');
            btn.textContent = '关注';
            showToast('已取消关注', 'info');
        }

        saveFollows(follows);
        // 关注关系同步到云端，换设备/换页面也能看到
        if (window.QNCloud) {
            var mine = follows.filter(function (f) { return f.follower_email === currentUser.email; });
            QNCloud.saveRelations(currentUser.email, { follows: mine });
        }
        renderSidebar();
    };

    // ===== 分享 =====
    window.sharePost = function (postId) {
        var url = window.location.origin + window.location.pathname.replace(/[^/]+$/, '') + 'qingning-forum-detail.html?id=' + postId;
        if (navigator.clipboard) {
            navigator.clipboard.writeText(url).then(function () {
                showToast('链接已复制到剪贴板', 'success');
            }).catch(function () {
                showToast('分享链接：' + url, 'info');
            });
        } else {
            showToast('分享链接：' + url, 'info');
        }
    };

    // ===== 开关评论 =====
    window.toggleCommentsEnabled = function (postId, btn) {
        if (!currentUser) return;

        var posts = loadPosts();
        var post = posts.find(function (p) { return String(p.id) === String(postId); });
        if (!post) return;

        post.comments_enabled = post.comments_enabled === false ? true : false;
        savePosts(posts);

        if (post.comments_enabled) {
            showToast('已开启评论', 'success');
        } else {
            showToast('已关闭评论', 'info');
        }

        // 重新渲染该帖子
        var card = document.getElementById('post-' + postId);
        if (card) {
            var newCard = createPostCard(post);
            card.replaceWith(newCard);
        }
    };

    // ===== 发帖框评论开关 =====
    window.toggleComposeComments = function () {
        window._composeCommentsEnabled = !window._composeCommentsEnabled;
        var btn = document.getElementById('composeCommentToggle');
        if (btn) {
            btn.style.color = window._composeCommentsEnabled ? '#22c55e' : '#64748b';
            btn.title = window._composeCommentsEnabled ? '允许评论' : '禁止评论';
        }
        showToast(window._composeCommentsEnabled ? '已开启评论' : '已关闭评论', 'info');
    };

    // ===== 查看用户主页 =====
    window.viewProfile = function (email) {
        window.location.href = 'profile.html?user=' + encodeURIComponent(email);
    };

    // ===== 帖子内容展开/折叠 =====
    window.togglePostExpand = function (postId, btn) {
        var contentEl = document.getElementById('postContent-' + postId);
        if (!contentEl) return;
        if (contentEl.classList.contains('collapsed')) {
            contentEl.classList.remove('collapsed');
            btn.textContent = '收起';
        } else {
            contentEl.classList.add('collapsed');
            btn.textContent = '展开全文';
        }
    };

    // ===== 图片预览 =====
    window.previewImage = function (src) {
        var overlay = $('#imageOverlay');
        var img = $('#overlayImage');
        img.src = src;
        overlay.classList.add('open');
    };

    window.closeImageOverlay = function () {
        var overlay = $('#imageOverlay');
        overlay.classList.remove('open');
    };

    // ===== 页面切换 =====
    window.switchPage = function (page) {
        currentPage = page;

        // 更新标签页样式
        $$('.tab-item').forEach(function (el) {
            el.classList.toggle('active', el.getAttribute('data-tab') === page);
        });

        // 更新导航链接
        $('#navHome').classList.toggle('active', page === 'home');
        $('#navDiscover').classList.toggle('active', page === 'discover');

        // 更新移动端导航
        $('#mobNavHome').classList.toggle('active', page === 'home');
        $('#mobNavDiscover').classList.toggle('active', page === 'discover');

        // 切换内容
        if (page === 'home') {
            $('#homeFeed').style.display = 'block';
            $('#discoverSection').classList.remove('active');
            renderFeed();
        } else if (page === 'discover') {
            $('#homeFeed').style.display = 'none';
            $('#discoverSection').classList.add('active');
            renderDiscover();
        }
    };

    // ===== 发现页 =====
    function renderDiscover() {
        renderHotPosts();
        renderRecommendUsers();
    }

    function renderHotPosts() {
        var posts = loadPosts();
        var container = $('#hotPosts');
        container.innerHTML = '';

        // 按点赞数排序
        posts.sort(function (a, b) {
            return (b.likes ? b.likes.length : 0) - (a.likes ? a.likes.length : 0);
        });

        if (posts.length === 0) {
            container.innerHTML = '<div class="empty-state"><p>暂无热门帖子</p></div>';
            return;
        }

        // 只显示有点赞的帖子，最多20条
        var hotPosts = posts.filter(function (p) { return p.likes && p.likes.length > 0; }).slice(0, 20);
        if (hotPosts.length === 0) {
            container.innerHTML = '<div class="empty-state"><p>暂无热门帖子，去点赞吧！</p></div>';
            return;
        }

        hotPosts.forEach(function (post) {
            container.appendChild(createPostCard(post));
        });
    }

    function renderRecommendUsers() {
        var container = $('#recommendUsers');
        container.innerHTML = '';

        var users = getAllUsers();
        if (!currentUser) return;

        // 过滤掉自己
        users = users.filter(function (u) { return u.email !== currentUser.email; });

        // 随机排序
        users.sort(function () { return Math.random() - 0.5; });

        // 最多显示5个
        var recommend = users.slice(0, 5);

        if (recommend.length === 0) {
            container.innerHTML = '<div style="text-align:center;color:#64748b;padding:20px;">暂无推荐用户</div>';
            return;
        }

        var follows = loadFollows();

        recommend.forEach(function (user) {
            var isFollowing = follows.some(function (f) {
                return f.follower_email === currentUser.email && f.following_email === user.email;
            });

            var item = document.createElement('div');
            item.className = 'recommend-user-item';
            item.innerHTML =
                '<div class="recommend-user-left">' +
                '<div class="recommend-user-avatar" data-email="' + user.email + '" onclick="viewProfile(\'' + user.email + '\')"></div>' +
                '<div>' +
                '<div class="recommend-user-name" onclick="viewProfile(\'' + user.email + '\')">' +
                escapeHtml(user.username || user.email.split('@')[0]) +
                (user.email === ADMIN_EMAIL ? ' <span style="color:#22c55e;font-size:11px;">&#9733;</span>' : '') +
                '</div>' +
                '<div class="recommend-user-email">' + escapeHtml(user.email) + '</div>' +
                '</div></div>' +
                '<button class="follow-btn ' + (isFollowing ? 'following' : '') + '" ' +
                'onclick="toggleFollow(\'' + user.email + '\', this)">' +
                (isFollowing ? '已关注' : '关注') + '</button>';

            container.appendChild(item);

            // 渲染头像
            setTimeout(function () {
                var avatarEl = item.querySelector('.recommend-user-avatar');
                if (avatarEl) renderAvatar(avatarEl, user, 40);
            }, 0);
        });
    }

    // ===== 通知 =====
    function addNotification(type, fromEmail, postId) {
        if (!currentUser) return;

        var notifs = loadNotifications();
        notifs.unshift({
            id: generateId(),
            type: type,
            from_email: fromEmail,
            post_id: postId || '',
            created_at: new Date().toISOString(),
            read: false
        });

        // 最多保留100条
        if (notifs.length > 100) notifs = notifs.slice(0, 100);
        saveNotifications(notifs);
        updateNotifBadge();
    }

    function updateNotifBadge() {
        var notifs = loadNotifications();
        var unread = notifs.filter(function (n) { return !n.read; }).length;
        var badge = $('#navNotifCount');
        if (unread > 0) {
            badge.style.display = 'flex';
            badge.textContent = unread > 99 ? '99+' : unread;
        } else {
            badge.style.display = 'none';
        }
    }

    window.toggleNotifPanel = function () {
        var panel = $('#notifPanel');
        if (panel.classList.contains('open')) {
            panel.classList.remove('open');
        } else {
            panel.classList.add('open');
            renderNotifications();
            // 标记全部已读
            markAllNotifsRead();
        }
    };

    function renderNotifications() {
        var notifs = loadNotifications();
        var container = $('#notifList');
        container.innerHTML = '';

        if (notifs.length === 0) {
            container.innerHTML = '<div class="notif-empty">暂无通知</div>';
            return;
        }

        // 最多显示30条
        var display = notifs.slice(0, 30);

        display.forEach(function (notif) {
            var fromProfile = getUserProfile(notif.from_email);
            var text = '';
            var iconClass = '';
            var iconContent = '';

            if (notif.type === 'like') {
                iconClass = 'like';
                iconContent = '&#10084;';
                text = '<strong>' + escapeHtml(fromProfile.username || notif.from_email.split('@')[0]) + '</strong> 赞了你的帖子';
            } else if (notif.type === 'comment') {
                iconClass = 'comment';
                iconContent = '&#128172;';
                text = '<strong>' + escapeHtml(fromProfile.username || notif.from_email.split('@')[0]) + '</strong> 评论了你的帖子';
            } else if (notif.type === 'follow') {
                iconClass = 'follow';
                iconContent = '&#128101;';
                text = '<strong>' + escapeHtml(fromProfile.username || notif.from_email.split('@')[0]) + '</strong> 关注了你';
            }

            var item = document.createElement('div');
            item.className = 'notif-item' + (notif.read ? ' read' : ' unread');
            item.innerHTML =
                '<div class="notif-icon ' + iconClass + '">' + iconContent + '</div>' +
                '<div class="notif-body">' +
                '<div class="notif-text">' + text + '</div>' +
                '<div class="notif-time">' + formatDate(notif.created_at) + '</div>' +
                '</div>';

            // 点击通知跳转
            if (notif.post_id) {
                item.onclick = function () {
                    toggleNotifPanel();
                    switchPage('home');
                    setTimeout(function () {
                        var card = document.getElementById('post-' + notif.post_id);
                        if (card) {
                            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            card.style.borderColor = '#22c55e';
                            setTimeout(function () { card.style.borderColor = ''; }, 2000);
                        }
                    }, 300);
                };
            }

            container.appendChild(item);
        });
    }

    function markAllNotifsRead() {
        var notifs = loadNotifications();
        var changed = false;
        notifs.forEach(function (n) {
            if (!n.read) { n.read = true; changed = true; }
        });
        if (changed) {
            saveNotifications(notifs);
            updateNotifBadge();
        }
    }

    window.markAllNotifsReadAndRender = function () {
        markAllNotifsRead();
        renderNotifications();
        showToast('已全部标记为已读', 'success');
    };

    // ===== 聚焦发帖框 =====
    window.focusCompose = function () {
        if (!currentUser) {
            window.location.href = 'auth.html';
            return;
        }
        switchPage('home');
        setTimeout(function () {
            var input = $('#composeInput');
            if (input) input.focus();
            // 滚动到发帖框
            var box = $('#composeBox');
            if (box) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 100);
    };

    // ===== 下拉刷新 =====
    function initPullRefresh() {
        var startY = 0;
        var pulling = false;
        var container = $('#homeFeed');

        container.addEventListener('touchstart', function (e) {
            if (window.scrollY <= 0) {
                startY = e.touches[0].clientY;
                pulling = true;
            }
        });

        container.addEventListener('touchmove', function (e) {
            if (!pulling) return;
            var diff = e.touches[0].clientY - startY;
            if (diff > 60) {
                var indicator = $('#pullRefreshIndicator');
                if (indicator) indicator.classList.add('visible');
            }
        });

        container.addEventListener('touchend', function () {
            if (!pulling) return;
            pulling = false;
            var indicator = $('#pullRefreshIndicator');
            if (indicator && indicator.classList.contains('visible')) {
                indicator.textContent = '正在刷新...';
                setTimeout(async function () {
                    if (window.QNCloud) await syncPostsFromCloud();
                    renderFeed();
                    indicator.classList.remove('visible');
                    indicator.textContent = '下拉刷新...';
                    showToast('刷新成功', 'success');
                }, 800);
            }
        });
    }

    // ===== 点击外部关闭通知面板 =====
    document.addEventListener('click', function (e) {
        var panel = $('#notifPanel');
        if (panel && panel.classList.contains('open')) {
            if (!panel.contains(e.target) && !e.target.closest('#navMessages') && !e.target.closest('#mobNavMessages')) {
                panel.classList.remove('open');
            }
        }
    });

    // ===== ESC 关闭图片预览 =====
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
            closeImageOverlay();
            var panel = $('#notifPanel');
            if (panel) panel.classList.remove('open');
        }
    });

    // ===== 初始化 =====
    async function init() {
        seedData();
        var loggedIn = checkAuth();

        // 邀请码访客提示（仅浏览）
        if (isInviteGuest()) {
            setTimeout(function () {
                showToast('当前为访客测试模式，仅可浏览内容', 'info');
            }, 600);
        }

        // 先用本地缓存渲染，避免白屏
        renderFeed();
        if (loggedIn) updateNotifBadge();
        renderSidebar();

        // 再从云端同步帖子/评论/资料，社区与论坛共用同一份数据
        if (window.QNCloud) {
            await syncPostsFromCloud();
            // 用云端资料刷新当前登录用户的昵称/头像，保证与论坛、个人主页一致
            if (loggedIn && currentUser) {
                var fresh = getUserProfile(currentUser.email);
                currentUser.username = fresh.username;
                currentUser.avatar_url = fresh.avatar_url;
                currentUser.bio = fresh.bio;
                // 同步关注关系，保证换设备后关注的作者一致
                try {
                    var rel = await QNCloud.getRelations(currentUser.email);
                    var localMine = loadFollows().filter(function (f) { return f.follower_email === currentUser.email; });
                    if ((rel.follows || []).length === 0 && localMine.length > 0) {
                        rel.follows = localMine;
                        QNCloud.saveRelations(currentUser.email, rel);
                    } else if (rel.follows && rel.follows.length) {
                        var others = loadFollows().filter(function (f) { return f.follower_email !== currentUser.email; });
                        saveFollows(others.concat(rel.follows));
                    }
                } catch (e) { }
                showLoggedInUI();
            }
            renderFeed();
            renderSidebar();
        }

        initComposeListeners();
        initPullRefresh();

        // 切回页面时自动从云端刷新，保证与论坛/其他设备内容一致
        document.addEventListener('visibilitychange', function () {
            if (document.visibilityState === 'visible' && window.QNCloud) {
                syncPostsFromCloud().then(function () { renderFeed(); });
            }
        });
    }

    // DOM 就绪后初始化
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

})();
