import { FastifyReply, FastifyRequest } from 'fastify';
import { ZodError, ZodSchema } from 'zod';

function formatZodErrors(err: ZodError) {
    return err.errors.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
    }));
}

function sendValidationError(reply: FastifyReply, message: string, err?: ZodError) {
    const formatted = err ? formatZodErrors(err) : undefined;
    const primaryMessage =
        formatted && formatted.length > 0
            ? `${formatted[0].field || 'request'}: ${formatted[0].message}`
            : message;
    reply.status(400).send({
        success: false,
        message: primaryMessage,
        ...(formatted && { errors: formatted }),
    });
}

export function validateBody(schema: ZodSchema) {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
        const result = schema.safeParse(request.body);
        if (!result.success) {
            sendValidationError(reply, 'Validation error', result.error);
            return;
        }

        request.body = result.data;
    };
}

export function validateQuery(schema: ZodSchema) {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
        const result = schema.safeParse(request.query);
        if (!result.success) {
            sendValidationError(reply, 'Validation error', result.error);
            return;
        }

        request.query = result.data;
    };
}

export function validateParams(schema: ZodSchema) {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
        const result = schema.safeParse(request.params);
        if (!result.success) {
            sendValidationError(reply, 'Validation error', result.error);
            return;
        }

        request.params = result.data;
    };
}
