'use strict';

const BaseTemplate = require('../core/BaseTemplate');

/**
 * Stub for Video Player component.
 * Pre-roll / mid-roll validation is time-based, which requires a different design
 * than the scroll-based approach used by the other three archetypes.
 *
 * Do NOT include video_player in the CI matrix until this template is implemented.
 * It throws deliberately so a misconfigured job fails loudly rather than silently passing.
 */
class VideoPanelTemplate extends BaseTemplate {
    async validateAppFunctionality() {
        throw new Error(
            'VideoPanelTemplate is not yet implemented. ' +
            'Pre-roll/mid-roll validation requires a time-based design — see README Known Gaps.'
        );
    }

    async validateAdFunctionality() {
        throw new Error(
            'VideoPanelTemplate is not yet implemented. ' +
            'Pre-roll/mid-roll validation requires a time-based design — see README Known Gaps.'
        );
    }
}

module.exports = VideoPanelTemplate;
