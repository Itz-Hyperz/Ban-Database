'use strict';

for (const carousel of document.querySelectorAll('[data-directory-carousel]')) {
    const track = carousel.querySelector('.directory-grid');
    const cards = Array.from(track.children);
    const links = cards.map(card => card.querySelector('a'));
    const controls = carousel.querySelector('.directory-controls');
    const toggle = controls.querySelector('[data-carousel-toggle]');
    const previous = controls.querySelector('[data-carousel-previous]');
    const next = controls.querySelector('[data-carousel-next]');
    const position = controls.querySelector('[data-carousel-position]');
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    let playing = !reducedMotion.matches;
    let inView = false;
    let hovered = false;
    let timer;
    let frame;
    let automaticMove = false;
    let target;
    let direction = 1;
    let step = 0;
    let perView = 1;
    let last = 0;
    let shownStart;
    let shownCount;
    let playOnPointerClick;

    function current() {
        return step ? Math.max(0, Math.min(Math.round(track.scrollLeft / step), last)) : 0;
    }

    function update() {
        const start = current();
        const end = start + perView;
        if (shownStart === start && shownCount === perView) return;
        shownStart = start;
        shownCount = perView;
        position.textContent = (perView === 1 ? String(start + 1) : (start + 1) + '–' + end) + ' of ' + cards.length;
        previous.setAttribute('aria-disabled', String(start === 0));
        next.setAttribute('aria-disabled', String(start === last));
        for (const [index, card] of cards.entries()) {
            const visible = index >= start && index < end;
            links[index].tabIndex = visible ? 0 : -1;
            if (visible || card.contains(document.activeElement)) card.removeAttribute('aria-hidden');
            else card.setAttribute('aria-hidden', 'true');
        }
    }

    function cancelMove() {
        cancelAnimationFrame(frame);
        frame = undefined;
        target = undefined;
        automaticMove = false;
        track.classList.remove('is-moving');
    }

    function schedule() {
        clearTimeout(timer);
        if (!playing || !last || !inView || hovered || document.hidden) return;
        timer = setTimeout(() => {
            const start = current();
            if (start === last) direction = -1;
            else if (start === 0) direction = 1;
            move(start + direction, true);
        }, 8000);
    }

    function setPlaying(value) {
        playing = value;
        toggle.textContent = value ? 'Pause' : 'Play';
        position.setAttribute('aria-live', value ? 'off' : 'polite');
        if (!value && automaticMove) cancelMove();
        schedule();
    }

    function move(index, automatic = false) {
        cancelMove();
        target = Math.max(0, Math.min(index, last));
        const start = track.scrollLeft;
        const destination = Math.min(target * step, track.scrollWidth - track.clientWidth);
        const finish = () => {
            track.scrollLeft = destination;
            cancelMove();
            update();
            schedule();
        };
        if (reducedMotion.matches || Math.abs(start - destination) < 1) return finish();

        automaticMove = automatic;
        track.classList.add('is-moving');
        const started = performance.now();
        const duration = automatic ? 780 : 400;
        function animate(now) {
            const progress = Math.max(0, Math.min((now - started) / duration, 1));
            if (progress === 1) return finish();
            const eased = progress * progress * (3 - 2 * progress);
            track.scrollLeft = start + (destination - start) * eased;
            frame = requestAnimationFrame(animate);
        }
        frame = requestAnimationFrame(animate);
    }

    function measure() {
        const start = current();
        cancelMove();
        const first = cards[0].getBoundingClientRect();
        step = cards[1].getBoundingClientRect().left - first.left;
        perView = Math.min(cards.length, Number(getComputedStyle(track).getPropertyValue('--cards-per-view')) || 1);
        last = cards.length - perView;
        controls.hidden = last === 0;
        if (last) carousel.setAttribute('aria-roledescription', 'carousel');
        else carousel.removeAttribute('aria-roledescription');
        track.scrollLeft = Math.min(start, last) * step;
        update();
        schedule();
    }

    function navigate(delta) {
        const start = target ?? current();
        setPlaying(false);
        if (start + delta >= 0 && start + delta <= last) move(start + delta);
    }

    function interrupt() {
        setPlaying(false);
        cancelMove();
    }

    carousel.dataset.carouselReady = '';
    track.addEventListener('scroll', update, { passive: true });
    track.addEventListener('pointerdown', interrupt, { passive: true });
    track.addEventListener('wheel', event => { if (event.deltaX || event.shiftKey) interrupt(); }, { passive: true });
    track.addEventListener('focusout', () => requestAnimationFrame(() => { shownStart = undefined; update(); }));
    carousel.addEventListener('focusin', () => setPlaying(false));
    carousel.addEventListener('pointerenter', event => {
        if (event.pointerType !== 'mouse') return;
        hovered = true;
        if (automaticMove) cancelMove();
        schedule();
    });
    carousel.addEventListener('pointerleave', event => {
        if (event.pointerType !== 'mouse') return;
        hovered = false;
        schedule();
    });
    // A pointer click may focus the toggle before its click event pauses or resumes rotation.
    toggle.addEventListener('pointerdown', () => { playOnPointerClick = !playing; });
    toggle.addEventListener('click', event => setPlaying(event.detail ? playOnPointerClick ?? !playing : !playing));
    previous.addEventListener('click', () => navigate(-1));
    next.addEventListener('click', () => navigate(1));
    reducedMotion.addEventListener('change', () => { if (reducedMotion.matches) interrupt(); });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && automaticMove) cancelMove();
        schedule();
    });

    new IntersectionObserver(([entry]) => {
        inView = entry.intersectionRatio >= .3;
        if (!inView && automaticMove) cancelMove();
        schedule();
    }, { threshold: .3 }).observe(track);
    new ResizeObserver(measure).observe(track);
    measure();
    setPlaying(playing);
}
