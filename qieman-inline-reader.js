// ==UserScript==
// @name         且慢小组 · 原地阅读全文
// @namespace    qieman-inline-reader
// @version      1.2.1
// @description  在且慢小组内展开帖子和图文文章，原地浏览完整图集。
// @match        https://qieman.com/*
// @run-at       document-start
// @noframes
// @grant        none
// ==/UserScript==

(() => {
    'use strict';

    const fullButton = '.content-item [role="button"][aria-label="全文"]';
    const photoSelector = 'img.image-item, img.image-item-detail, img.qm-article-photo';
    const states = new WeakMap();
    const photoCache = new WeakMap();

    function compact(text) {
        return text.replace(/[\s\u200b\ufeff]+/gu, '');
    }

    function articleBody(post) {
        // 文章的富文本位于标题下方，正文中直接穿插图片。
        const content = post.querySelector('.line-break + div > .ant-spin-nested-loading > .ant-spin-container');
        return content?.firstElementChild?.firstElementChild || null;
    }

    function imageSource(image) {
        if (/^https?:\/\//i.test(image.currentSrc)) return image.currentSrc;
        return /^https?:\/\//i.test(image.src) ? image.src : '';
    }

    // 只重建排版元素，不复制详情页的脚本、事件、ID 或站点组件。
    const articleTags = new Set([
        'P', 'DIV', 'BR', 'SPAN', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'SUP', 'SUB',
        'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'A'
    ]);

    function copyArticle(node, parent) {
        if (node.nodeType === 3) {
            parent.append(node.nodeValue);
            return;
        }
        if (node.nodeType !== 1) return;
        if (node.tagName === 'IMG') {
            const src = imageSource(node);
            if (!src) return;
            const image = document.createElement('img');
            image.className = 'qm-article-photo';
            image.alt = node.alt || '';
            image.loading = 'lazy';
            image.style.cssText = 'display:block;max-width:100%;height:auto;margin:0 auto;cursor:zoom-in';
            if (node.width > 0 && node.height > 0) {
                image.style.aspectRatio = 'auto ' + node.width + ' / ' + node.height;
            }
            image.src = src;
            parent.append(image);
            return;
        }
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'SVG', 'NOSCRIPT'].includes(node.tagName)) return;
        let target = parent;
        if (articleTags.has(node.tagName)) {
            target = document.createElement(node.tagName.toLowerCase());
            if (node.tagName === 'P') target.style.cssText = 'margin:0;min-height:1.4em';
            if (node.tagName === 'A' && /^https?:\/\//i.test(node.href)) {
                target.href = node.href;
                target.target = '_blank';
                target.rel = 'noopener noreferrer';
            }
            for (const prop of ['color', 'fontSize', 'fontWeight', 'fontStyle', 'textAlign', 'textDecorationLine']) {
                if (node.style[prop]) target.style[prop] = node.style[prop];
            }
            // 列表页把摘要内的 span 都当作“全文”按钮。只让文章文字沿用详情页的实际排版。
            if (node.tagName === 'P' || node.tagName === 'SPAN') {
                const original = node.ownerDocument.defaultView.getComputedStyle(node);
                for (const property of ['color', 'font-family', 'font-size', 'line-height']) {
                    target.style.setProperty(property, original.getPropertyValue(property), 'important');
                }
                target.style.setProperty('cursor', 'inherit', 'important');
                target.style.setProperty('user-select', 'text', 'important');
            }
            parent.append(target);
        }
        for (const child of node.childNodes) copyArticle(child, target);
    }

    function renderArticle(source) {
        const article = document.createElement('div');
        article.className = 'qm-article';
        article.style.cssText = 'white-space:normal;overflow-wrap:anywhere;max-width:100%';
        for (const child of source.childNodes) copyArticle(child, article);
        return article;
    }

    function readBody(doc, postId, prefix) {
        const post = doc.getElementById(postId);
        if (!post || !post.closest('#content-detail-container')) return '';

        const article = articleBody(post);
        if (article && compact(article.textContent).startsWith(prefix) && article.textContent.trim()) {
            return renderArticle(article);
        }

        // 只在这条帖子的正文中匹配摘要，避免把作者信息、引用帖或评论带进列表。
        for (const block of post.querySelectorAll('.line-break > .content-item')) {
            if (block.closest('[id]') !== post || block.querySelector('[aria-label="全文"]')) continue;
            const text = block.innerText.trim();
            const normalized = compact(text);
            if (normalized.startsWith(prefix) && normalized.length > prefix.length) return text;
        }
        return '';
    }

    function detailUrl(postId) {
        const url = new URL('/content/content-detail', location.origin);
        url.searchParams.set('postId', postId);
        return url.href;
    }

    function loadDetail(url, read, signal) {
        return new Promise((resolve, reject) => {
            // 详情页由网站脚本渲染。按当前登录状态加载，读取所需内容后移除。
            const frame = document.createElement('iframe');
            frame.title = '加载且慢帖子';
            frame.tabIndex = -1;
            frame.setAttribute('aria-hidden', 'true');
            frame.style.cssText = 'position:fixed;top:0;left:-10000px;width:800px;height:600px;opacity:0;pointer-events:none;border:0';
            let finished = false;

            function finish(result) {
                if (finished) return;
                finished = true;
                clearInterval(poll);
                clearTimeout(timeout);
                signal?.removeEventListener('abort', cancel);
                frame.onload = null;
                frame.remove();
                if (result) resolve(result);
                else reject(new Error('未能读取帖子内容'));
            }

            function check() {
                const doc = frame.contentDocument;
                if (doc) {
                    const result = read(doc);
                    if (result) finish(result);
                }
            }

            const cancel = () => finish(null);
            const poll = setInterval(check, 250);
            const timeout = setTimeout(cancel, 20000);
            signal?.addEventListener('abort', cancel, { once: true });
            frame.onload = check;
            frame.src = url;
            document.body.append(frame);
        });
    }

    function makeButton(label, onClick) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.style.cssText = 'color:#236eb4;background:none;border:0;padding:2px 0;font:inherit;cursor:pointer';
        button.addEventListener('click', onClick);
        return button;
    }

    function temporaryStyle(element, property, value) {
        const previous = element.style.getPropertyValue(property);
        const priority = element.style.getPropertyPriority(property);
        element.style.setProperty(property, value, 'important');
        return () => {
            if (previous) element.style.setProperty(property, previous, priority);
            else element.style.removeProperty(property);
        };
    }

    async function expand(trigger, preview, postId) {
        const range = document.createRange();
        range.selectNodeContents(preview);
        range.setEndBefore(trigger);
        const prefix = compact(range.toString()).replace(/(?:\.{2,}|…+)$/u, '');
        let state = states.get(preview);
        if (!state || state.postId !== postId || state.prefix !== prefix) {
            state?.panel?.remove();
            state = { postId, prefix, content: null, panel: null, loading: false };
            states.set(preview, state);
        }
        if (state.loading) return;

        // 普通点击卡片会打开详情，只隔离这个阅读区域里的点击。
        state.panel?.remove();
        const originalBody = trigger.parentElement;
        const panel = originalBody.cloneNode(false);
        panel.removeAttribute('id');
        panel.addEventListener('click', event => event.stopPropagation());
        preview.after(panel);
        state.panel = panel;
        const url = detailUrl(postId);
        if (!state.content) {
            state.loading = true;
            panel.setAttribute('role', 'status');
            panel.textContent = '正在加载全文…';
            try {
                state.content = await loadDetail(url, doc => readBody(doc, postId, prefix));
            } catch {
                if (!preview.isConnected || states.get(preview) !== state) {
                    panel.remove();
                    return;
                }
                const original = document.createElement('a');
                original.href = url;
                original.target = '_blank';
                original.rel = 'noopener';
                original.textContent = '打开原帖';
                panel.replaceChildren('全文加载失败，可再点“全文”重试，或', original, '。');
                return;
            } finally {
                state.loading = false;
            }
        }
        if (!preview.isConnected || !trigger.isConnected || states.get(preview) !== state ||
            preview.closest('[id]')?.id !== postId) {
            panel.remove();
            return;
        }

        panel.removeAttribute('role');
        // 将全文放回摘要文字所在层，沿用原生字色、对齐、行距和换行规则。
        originalBody.before(panel);
        panel.style.cursor = 'text';
        panel.style.userSelect = 'text';
        const restoreStyles = [temporaryStyle(originalBody, 'display', 'none')];
        if (typeof state.content !== 'string') {
            // 允许外层弹性布局随卡片收窄，宽截图不会撑开信息流。
            const wrapper = preview.firstElementChild;
            if (wrapper?.classList.contains('line-break')) {
                restoreStyles.push(temporaryStyle(wrapper, 'min-width', '0'));
                restoreStyles.push(temporaryStyle(wrapper, 'width', '100%'));
            }
            panel.style.width = '100%';
            panel.style.minWidth = '0';
            panel.style.maxWidth = '100%';
            const strip = preview.closest('.line-break')?.nextElementSibling;
            const gallery = strip?.querySelector('img.image-item')?.parentElement;
            if (gallery && strip.classList.contains('ant-spin-nested-loading')) {
                const images = collectPhotos(state.content, 'img.qm-article-photo');
                const thumbs = collectPhotos(gallery, 'img.image-item');
                if (hasAllPhotos(images, thumbs, galleryTotal(gallery, thumbs))) {
                    photoCache.set(gallery, { postId, images });
                    restoreStyles.push(temporaryStyle(strip, 'display', 'none'));
                }
            }
        }
        const collapse = makeButton('收起全文', () => {
            panel.remove();
            state.panel = null;
            for (const restore of restoreStyles) restore();
            trigger.focus({ preventScroll: true });
            const rect = preview.getBoundingClientRect();
            if (rect.bottom < 0 || rect.top >= window.innerHeight) {
                preview.scrollIntoView({ block: 'center' });
            }
        });
        collapse.style.display = 'block';
        panel.replaceChildren(state.content, collapse);
    }

    // 列表和详情页的图片处理参数不同。只按同一帖子、同一资源匹配大图。
    function photoKey(src) {
        return src.split(/[?#]/, 1)[0];
    }

    function collectPhotos(container, selector, post = null) {
        const photos = [];
        for (const image of container.querySelectorAll(selector)) {
            if (post && image.closest('[id]') !== post) continue;
            const src = imageSource(image);
            if (src) photos.push({ src, key: photoKey(src), alt: image.alt || '' });
        }
        return photos;
    }

    function galleryTotal(gallery, thumbs) {
        const label = gallery.lastElementChild?.textContent?.trim() || '';
        return /^\d+$/.test(label) ? Math.max(thumbs.length, Number(label)) : thumbs.length;
    }

    function hasAllPhotos(images, thumbs, total) {
        return images.length >= total && thumbs.every(thumb => images.some(image => image.key === thumb.key));
    }

    function readPhotos(doc, postId, thumbs, total) {
        const post = doc.getElementById(postId);
        if (!post?.closest('#content-detail-container')) return null;
        const article = articleBody(post);
        // 普通帖子有独立的图片栏，文章则按正文顺序读取所有图片。
        const images = article ? collectPhotos(article, 'img') : collectPhotos(post, 'img.image-item-detail', post);
        if (!hasAllPhotos(images, thumbs, total)) return null;
        if (!article && images.length === thumbs.length) {
            return thumbs.map(thumb => images.find(image => image.key === thumb.key));
        }
        return images;
    }

    function showPhotos(selected, postId, fromCounter) {
        const article = selected.closest('.qm-article');
        const gallery = article || selected.parentElement;
        const thumbs = collectPhotos(gallery, photoSelector);
        const total = article ? thumbs.length : galleryTotal(gallery, thumbs);
        const cached = photoCache.get(gallery);
        const cacheHit = cached?.postId === postId && hasAllPhotos(cached.images, thumbs, total);
        let photos = cacheHit ? cached.images : thumbs;
        let loading = !article && !cacheHit;
        const selectedKey = photoKey(imageSource(selected));
        let index = [...gallery.querySelectorAll(photoSelector)].filter(imageSource).indexOf(selected);
        if (index < 0) return;
        if (photos[index]?.key !== selectedKey) index = photos.findIndex(p => p.key === selectedKey);
        if (fromCounter && total > thumbs.length) index = thumbs.length;

        const dialog = document.createElement('dialog');
        dialog.className = 'qm-photo-viewer';
        dialog.setAttribute('aria-label', '帖子图片预览');
        const style = document.createElement('style');
        style.textContent = `
            dialog.qm-photo-viewer {
                position: fixed; inset: 0; width: 100%; height: 100%;
                max-width: none; max-height: none; margin: 0; padding: 0; border: 0;
                overflow: hidden; background: rgba(10, 12, 16, .94); color: white;
            }
            .qm-photo-viewer .qm-stage {
                position: absolute; inset: 0; display: flex; overflow: auto;
                overscroll-behavior: contain; cursor: zoom-out;
            }
            .qm-photo-viewer .qm-stage img {
                display: block; flex: none; margin: auto; width: auto; height: auto;
                max-width: 100%; max-height: 100%; cursor: zoom-in; border-radius: 0;
            }
            .qm-photo-viewer .qm-stage img.qm-original {
                max-width: none; max-height: none; cursor: zoom-out;
            }
            .qm-photo-viewer button, .qm-photo-viewer output {
                position: absolute; background: rgba(0, 0, 0, .62); color: white;
                padding: 0; border: 0; border-radius: 24px; text-align: center;
            }
            .qm-photo-viewer button {
                width: 44px; height: 44px; font: 32px/44px sans-serif; cursor: pointer;
            }
            .qm-photo-viewer button:hover { background: rgba(60, 60, 60, .9); }
            .qm-photo-viewer button:focus-visible { outline: 2px solid white; }
            .qm-photo-viewer output {
                top: 12px; left: 50%; transform: translateX(-50%); padding: 5px 12px;
                font: 14px/22px sans-serif; pointer-events: none;
            }
            .qm-photo-viewer output:empty { display: none; }
        `;
        const stage = document.createElement('div');
        stage.className = 'qm-stage';
        const picture = document.createElement('img');
        const status = document.createElement('output');
        const controller = new AbortController();
        stage.append(picture);
        dialog.append(style, stage, status);

        function control(label, symbol, position, action) {
            const button = document.createElement('button');
            button.type = 'button';
            button.title = label;
            button.setAttribute('aria-label', label);
            button.textContent = symbol;
            button.style.cssText = position;
            button.addEventListener('click', action);
            dialog.append(button);
        }

        function displayPhoto(offset, keepZoom = false) {
            const length = loading ? total : photos.length;
            index = (index + offset + length) % length;
            const photo = photos[index];
            const count = length > 1 ? (index + 1) + ' / ' + length : '';
            picture.onerror = null;
            picture.onload = null;
            if (!photo) {
                picture.style.display = 'none';
                status.textContent = count + ' · 正在加载图集…';
                return;
            }
            picture.style.removeProperty('display');
            status.textContent = count;
            picture.alt = photo.alt || '帖子配图 ' + (index + 1);
            if (!keepZoom) {
                picture.classList.remove('qm-original');
                stage.scrollTo(0, 0);
            }
            const fallback = thumbs.find(thumb => thumb.key === photo.key)?.src;
            picture.onerror = () => {
                if (fallback && picture.src !== fallback) picture.src = fallback;
                else status.textContent = '图片加载失败';
            };
            picture.onload = () => { status.textContent = count; };
            if (picture.src !== photo.src || !picture.naturalWidth) picture.src = photo.src;
        }

        control('关闭预览 (Esc)', '×', 'top:12px;right:16px', () => dialog.close());
        if (total > 1 || photos.length > 1) {
            control('上一张', '‹', 'left:12px;top:calc(50% - 22px)', () => displayPhoto(-1));
            control('下一张', '›', 'right:16px;top:calc(50% - 22px)', () => displayPhoto(1));
        }
        dialog.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                dialog.close();
            } else if ((total > 1 || photos.length > 1) && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
                event.preventDefault();
                event.stopPropagation();
                displayPhoto(event.key === 'ArrowLeft' ? -1 : 1);
            }
        });
        stage.addEventListener('click', event => {
            if (event.target === stage) {
                dialog.close();
                return;
            }
            const rect = picture.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            if (picture.classList.toggle('qm-original')) {
                // 放大长截图时，把点击的内容移到视口中央。
                const x = (event.clientX - rect.left) / rect.width;
                const y = (event.clientY - rect.top) / rect.height;
                stage.scrollTo(x * picture.width - stage.clientWidth / 2,
                    y * picture.height - stage.clientHeight / 2);
            }
        });
        dialog.addEventListener('close', () => {
            controller.abort();
            dialog.remove();
        }, { once: true });

        document.body.append(dialog);
        dialog.showModal();
        displayPhoto(0);

        // 列表最多只给三张缩略图。详情返回后用完整图集替换，并保留正在查看的位置。
        if (!loading) return;
        loadDetail(detailUrl(postId), doc => readPhotos(doc, postId, thumbs, total), controller.signal)
            .then(images => {
                if (!dialog.open) return;
                loading = false;
                photoCache.set(gallery, { postId, images });
                const current = photos[index];
                if (current && images[index]?.key !== current.key) {
                    index = images.findIndex(image => image.key === current.key);
                }
                photos = images;
                displayPhoto(0, Boolean(current));
            })
            .catch(() => {
                if (!dialog.open) return;
                loading = false;
                if (total <= thumbs.length) return;
                if (!photos[index]) index = photos.length - 1;
                displayPhoto(0);
                status.textContent = '图集加载失败，关闭后可重试';
            });
    }

    function onActivate(event) {
        if (!/^\/content\/group-detail\/[^/]+\/?$/.test(location.pathname)) return;
        if (event.type === 'keydown') {
            if (event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return;
        } else if (event.button !== 0) return;
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        if (!(event.target instanceof Element)) return;
        // 第三张缩略图上的数字是独立元素，点击它可直接查看第 4 张。
        let photo = event.target.closest(photoSelector);
        const fromCounter = !photo && event.target.previousElementSibling?.matches('img.image-item') &&
            /^\d+$/.test(event.target.textContent.trim());
        if (fromCounter) photo = event.target.previousElementSibling;
        if (photo && imageSource(photo)) {
            const postId = photo.closest('[id]')?.id;
            if (!/^\d+$/.test(postId || '')) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            showPhotos(photo, postId, fromCounter);
            return;
        }
        const trigger = event.target.closest(fullButton);
        if (!trigger) return;
        const preview = trigger.closest('.content-item');
        const postId = preview.closest('[id]')?.id;
        if (!/^\d+$/.test(postId || '')) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void expand(trigger, preview, postId);
    }

    // 事件委托同时覆盖滚动加载的新帖子和站内切换后进入的小组页。
    window.addEventListener('click', onActivate, true);
    window.addEventListener('keydown', onActivate, true);
})();
