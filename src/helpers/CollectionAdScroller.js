'use strict';

class CollectionAdScroller {
    async scroll(kind, scrolling) {
        const settings = scrolling[kind];
        const { width, height } = await driver.getWindowSize();
        const x = Math.floor(width / 2);
        await driver.action('pointer')
            .move({ x, y: Math.floor(height * settings.startY) })
            .down().pause(100)
            .move({ x, y: Math.floor(height * settings.endY) }, settings.durationMs)
            .up().perform();
        await driver.pause(settings.settleMs);
    }
}

module.exports = CollectionAdScroller;
