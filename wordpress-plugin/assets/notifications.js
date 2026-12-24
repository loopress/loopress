// Badge with the number of Loopress notifications in the admin bar and the sidebar menu, and the
// detail by kind in the admin bar dropdown. A failed call shows nothing: the badge is a hint,
// never something to wait for.
(function () {
    var cfg = window.loopressNotifications;
    if (!cfg) return;

    function group(items) {
        var groups = {};
        items.forEach(function (item) {
            var list = groups[item.status] || [];
            groups[item.status] = list;
            list.push(item);
        });
        return groups;
    }

    // The badges are rendered by the server with a spinner (reserved room, no layout shift): fill
    // them. The colour is the most serious kind present: red for an error, amber for a warning,
    // blue for a question, green with a tick when there is nothing to look at.
    var COLORS = { error: ['#d63638', '#fff'], warning: ['#dba617', '#1d2327'], info: ['#2271b1', '#fff'], none: ['#00a32a', '#fff'] };

    var TINTS = { error: 'rgba(214,54,56,.22)', warning: 'rgba(219,166,23,.22)', info: 'rgba(34,113,177,.28)' };

    function fill(count, groups) {
        var level = 'none';
        if (groups.error) level = 'error';
        else if (groups.warning) level = 'warning';
        else if (count) level = 'info';
        document.querySelectorAll('.loopress-badge').forEach(function (span) {
            span.style.background = COLORS[level][0];
            span.style.color = COLORS[level][1];
            span.textContent = count ? String(count) : '\u2713';
            span.classList.remove('is-loading');
        });
    }

    // Nothing to show (the call failed): keep the room, drop the spinner.
    function hide() {
        document.querySelectorAll('.loopress-badge').forEach(function (span) {
            span.classList.remove('is-loading');
            span.style.visibility = 'hidden';
        });
    }

    // The command that fixes the line above, from the developer's repo (the site is never changed
    // from here). A click copies it.
    function addFix(list, command, status) {
        var row = document.createElement('li');
        row.setAttribute('data-loopress-detail', '');
        // A native button: focusable, and Enter or Space copy like a click.
        row.innerHTML = '<button type="button" class="ab-item ab-empty-item"></button>';
        var cell = row.firstChild;
        cell.textContent = '$ ' + command;
        // A command reads left to right in every admin language.
        cell.dir = 'ltr';
        cell.title = cfg.labels.copy || 'Copy';
        cell.style.cssText = 'border:0;width:100%;text-align:left;font-size:inherit;height:auto;line-height:1.4;font-family:monospace;cursor:pointer;padding-top:0;padding-bottom:6px;box-sizing:border-box;background:' + TINTS[status] + ';box-shadow:inset 3px 0 0 ' + COLORS[status][0];
        cell.addEventListener('click', function (event) {
            event.preventDefault();
            // A refused copy (no permission, no HTTPS) leaves the command to select by hand.
            if (navigator.clipboard) navigator.clipboard.writeText(command).catch(function () { cell.title = command; });
        });
        list.appendChild(row);
    }

    function addDetail(list, groups) {
        ['error', 'warning', 'info'].filter(function (status) { return groups[status]; }).forEach(function (status) {
            var heading = document.createElement('li');
            heading.setAttribute('data-loopress-detail', '');
            heading.innerHTML = '<div class="ab-item ab-empty-item"></div>';
            // Solid in the kind's colour for the title, a tint of it behind each line: readable on
            // the dark admin bar dropdown and its light colour schemes alike.
            heading.firstChild.style.cssText = 'font-weight:600;background:' + COLORS[status][0] + ';color:' + COLORS[status][1] + ' !important';
            heading.firstChild.textContent = (cfg.labels[status] || status) + ' (' + groups[status].length + ')';
            list.appendChild(heading);
            groups[status].forEach(function (item) {
                var line = document.createElement('li');
                line.setAttribute('data-loopress-detail', '');
                line.innerHTML = '<div class="ab-item ab-empty-item"></div>';
                line.firstChild.textContent = item.label;
                line.firstChild.title = item.label;
                line.firstChild.style.cssText = 'height:auto;line-height:1.4;white-space:normal;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;padding-top:0;padding-bottom:0;border-top:6px solid transparent;border-bottom:6px solid transparent;box-sizing:border-box;background:' + TINTS[status] + ';box-shadow:inset 3px 0 0 ' + COLORS[status][0];
                list.appendChild(line);
                if (item.fix) addFix(list, item.fix, status);
            });
        });
    }

    // Only the answer of the last call counts: an older one, slower, would bring back a question
    // answered since.
    var latest = 0;

    function load() {
        var call = ++latest;
        fetch(cfg.url, { headers: { 'X-WP-Nonce': cfg.nonce }, credentials: 'same-origin' })
            .then(function (response) { return response.ok ? response.json() : null; })
            .then(function (data) {
                if (call !== latest) return;
                if (!data) return hide();
                var groups = group(data.items);
                document.querySelectorAll('[data-loopress-detail]').forEach(function (row) { row.remove(); });
                document.querySelectorAll('.loopress-badge').forEach(function (span) { span.style.visibility = ''; });
                fill(data.count, groups);

                var menu = document.querySelector('#toplevel_page_loopress .wp-menu-name');
                var link = menu && menu.closest('a');
                if (link) {
                    link.title = Object.keys(groups).map(function (status) {
                        return (cfg.labels[status] || status) + ' (' + groups[status].length + '): ' + groups[status].map(function (item) { return item.label; }).join(', ');
                    }).join('\n');
                }
                if (!data.count) return;

                var list = document.querySelector('#wp-admin-bar-loopress-default');
                if (list) addDetail(list, groups);
            })
            .catch(function () {
                if (call === latest) hide();
            });
    }

    load();
    // The settings screen fires this after a consent answer, so the badge drops the question.
    window.addEventListener('loopress:notifications-changed', load);
})();
