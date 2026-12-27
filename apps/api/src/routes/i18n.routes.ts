import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { validateBody } from '../middleware/validate';
import {
    getSupportedTranslationLanguages,
    getTranslationRuntimeSettings,
    translateBatch,
} from '../services/i18n.service';
import { apiResponse } from '../utils/helpers';

const TRANSLATION_MAX_TEXTS = 160;
const TRANSLATION_MAX_TEXT_LENGTH = 750;
const TRANSLATION_MAX_TOTAL_CHARS = 24000;

const translateSchema = z.object({
    language: z.string().trim().min(2).max(12),
    source_language: z.string().trim().min(2).max(12).optional(),
    texts: z.array(z.string().min(1).max(TRANSLATION_MAX_TEXT_LENGTH)).min(1).max(
        TRANSLATION_MAX_TEXTS
    ),
});

export default async function i18nRoutes(fastify: FastifyInstance) {
    fastify.get('/api/public/i18n/languages', async (_request, reply) => {
        reply.header('Cache-Control', 'public, max-age=3600');
        reply.send(
            apiResponse(
                {
                    languages: getSupportedTranslationLanguages(),
                    settings: getTranslationRuntimeSettings(),
                },
                'Languages ready'
            )
        );
    });

    fastify.post(
        '/api/public/i18n/translate',
        { preHandler: [validateBody(translateSchema)] },
        async (request, reply) => {
            const payload = request.body as z.infer<typeof translateSchema>;
            const totalChars = payload.texts.reduce(
                (sum, text) => sum + String(text || '').trim().length,
                0
            );

            if (totalChars > TRANSLATION_MAX_TOTAL_CHARS) {
                reply.status(400).send({
                    success: false,
                    message: `Translation batch exceeds ${TRANSLATION_MAX_TOTAL_CHARS} characters`,
                });
                return;
            }

            try {
                const normalizedTexts = payload.texts.map((text) => String(text || '').trim());
                const result = await translateBatch({
                    language: payload.language,
                    sourceLanguage: payload.source_language,
                    texts: normalizedTexts,
                });

                reply.send(
                    apiResponse(
                        {
                            language: result.targetLanguage,
                            source_language: result.sourceLanguage,
                            rtl: result.rtl,
                            provider: result.provider,
                            degraded: result.degraded,
                            translations: result.translations,
                        },
                        'Translations ready'
                    )
                );
            } catch {
                const sourceLanguage = String(payload.source_language || 'en').trim() || 'en';
                const fallbackTranslations = Object.fromEntries(
                    payload.texts.map((text) => [String(text || '').trim(), String(text || '').trim()])
                );

                reply.send(
                    apiResponse(
                        {
                            language: payload.language,
                            source_language: sourceLanguage,
                            rtl: false,
                            provider: 'identity',
                            degraded: true,
                            translations: fallbackTranslations,
                        },
                        'Translations ready'
                    )
                );
            }
        }
    );
}
