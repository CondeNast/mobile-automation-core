'use strict';

/**
 * Returns the correct gesture + ad-reader adapter pair for a given platform.
 * This is the only place in the framework that knows which platform it's on.
 * Templates never import adapters directly — they receive them through this factory.
 *
 * Adding a new platform (e.g. web): write WebGestures.js + WebAdReader.js
 * in src/adapters/web/, add a 'web' branch below. Every existing template
 * gets web support immediately — no template changes required.
 */
class PlatformAdapterFactory {
    static create(platform) {
        switch (platform.toLowerCase()) {
            case 'ios':
                return {
                    gestures: new (require('../adapters/ios/IOSGestures'))(),
                    adReader: new (require('../adapters/ios/RunwayIOSAdReader'))(),
                };
            case 'android':
                return {
                    gestures: new (require('../adapters/android/AndroidGestures'))(),
                    adReader: new (require('../adapters/android/RunwayAndroidAdReader'))(),
                };
            default:
                throw new Error(
                    `Unsupported platform: "${platform}". ` +
                    `Add src/adapters/${platform}/Gestures.js + AdReader.js and a branch here.`
                );
        }
    }
}

module.exports = PlatformAdapterFactory;
