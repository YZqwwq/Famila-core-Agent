export function schemaForUser(userId: string): string
export function assertUniqueSchemas(users: Iterable<{ userId: string }>, resolveSchema?: typeof schemaForUser): void
