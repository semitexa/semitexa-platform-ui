<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Support;

/**
 * The process-wide holders a test sets for itself, put back as they were afterwards. A `reset()`
 * empties them for every test after this one, whatever stood in them, and a registry in place.
 */
final class KeptStatics
{
    /** @var list<array{\ReflectionProperty, mixed}> */
    private array $kept = [];

    /** @param class-string ...$classes whose static properties are as at the start of a process until putBack() */
    public static function of(string ...$classes): self
    {
        $self = new self();
        foreach ($classes as $class) {
            foreach ((new \ReflectionClass($class))->getProperties(\ReflectionProperty::IS_STATIC) as $property) {
                $self->kept[] = [$property, $property->getValue()];
                $property->setValue(null, $property->getDefaultValue());
            }
        }

        return $self;
    }

    public function putBack(): void
    {
        foreach ($this->kept as [$property, $value]) {
            $property->setValue(null, $value);
        }
    }
}
