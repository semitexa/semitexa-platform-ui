<?php

declare(strict_types=1);

namespace Semitexa\PlatformUi\Tests\Unit\Skins;

use PHPUnit\Framework\Attributes\Test;
use PHPUnit\Framework\Attributes\TestWith;
use PHPUnit\Framework\TestCase;
use Semitexa\Core\Http\Client\HttpClientInterface;
use Semitexa\Core\Http\Client\HttpResponse;
use Semitexa\Core\Support\ProjectRoot;
use Semitexa\Llm\Application\Service\LlmProviderRegistry;
use Semitexa\Llm\Application\Service\LlmProviderResolver;
use Semitexa\Llm\Application\Service\RemoteOllamaProvider;
use Semitexa\Llm\Domain\Contract\LlmConnectionSourceInterface;
use Semitexa\Llm\Domain\Model\LlmConnection;
use Semitexa\PlatformUi\Application\Console\Command\Skins\ExplainPromptCommand;
use Semitexa\PlatformUi\Application\Console\Command\Skins\GenerateSkinCommand;
use Semitexa\PlatformUi\Application\Console\Command\Skins\RefineSkinCommand;
use Semitexa\PlatformUi\Application\Console\Command\Skins\RunCommand;
use Semitexa\PlatformUi\Tests\Support\KeptStatics;
use Semitexa\Testing\Traits\BuildsContainerManagedObjects;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Tester\CommandTester;

/**
 * tk-skins-commands-ignore-the-stored-connection: the commands asked the provider with the highest priority, with its
 * key from .env, whatever LLM_BACKEND or the window "AI providers" said. No model answers here: each names whom it asked.
 */
final class SkinCommandsAskTheProviderInUseTest extends TestCase
{
    use BuildsContainerManagedObjects;

    private string $root = '';

    private string $before = '';

    private string|false $backend = false;

    private KeptStatics $statics;

    /** A project of its own, with the skin that skins:refine changes. */
    protected function setUp(): void
    {
        $this->before = (string) getcwd();
        $this->backend = getenv('LLM_BACKEND');
        putenv('LLM_BACKEND=second');
        $this->root = sys_get_temp_dir() . '/skins-' . bin2hex(random_bytes(6));
        mkdir($this->root . '/src/modules', recursive: true);
        file_put_contents($this->root . '/composer.json', '{}');
        chdir($this->root);
        $this->statics = KeptStatics::of(ProjectRoot::class);
        $made = new CommandTester(self::command(GenerateSkinCommand::class, []));
        self::assertSame(Command::SUCCESS, $made->execute(['algorithm' => 'balanced', 'hex' => '#336699', '--name' => 'mine', '--write' => true]), $made->getDisplay());
    }

    protected function tearDown(): void
    {
        chdir($this->before);
        $this->statics->putBack();
        putenv($this->backend === false ? 'LLM_BACKEND' : 'LLM_BACKEND=' . $this->backend);
        foreach (new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($this->root, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::CHILD_FIRST) as $file) {
            self::assertInstanceOf(\SplFileInfo::class, $file);
            $file->isDir() ? rmdir($file->getPathname()) : unlink($file->getPathname());
        }
        rmdir($this->root);
    }

    /**
     * @param class-string<Command> $command
     * @param array<string, string> $asked
     */
    #[Test]
    #[TestWith([ExplainPromptCommand::class, ['prompt' => 'a quiet sea']])]
    #[TestWith([GenerateSkinCommand::class, ['--prompt' => 'a quiet sea']])]
    #[TestWith([RefineSkinCommand::class, ['slug' => 'mine', '--prompt' => 'a quieter sea']])]
    #[TestWith([RunCommand::class, []])]
    public function the_stored_connection_is_asked_and_without_one_that_of_the_settings(string $command, array $asked): void
    {
        $ours = static fn (bool $keyIsUnusable = false): LlmConnection => new LlmConnection('c1', 'first', '<info>Ours</info>', ['its-model'], address: 'http://stored.test', keyIsUnusable: $keyIsUnusable);
        foreach ([
            'at http://stored.test is unreachable.' => [$ours()],
            'The connection "<info>Ours</info>" has a key that cannot be used.' => [$ours(true)],
            'at http://second.test is unreachable.' => [],
        ] as $said => $stored) {
            $run = new CommandTester(self::command($command, $stored));

            self::assertSame(Command::FAILURE, $run->execute($asked));
            self::assertStringContainsString($said, $run->getDisplay());
        }
    }

    /**
     * @param class-string<Command> $command
     * @param list<LlmConnection> $stored
     */
    private static function command(string $command, array $stored): Command
    {
        $http = self::createStub(HttpClientInterface::class);
        $http->method('send')->willReturn(new HttpResponse(503));
        $ofSettings = static fn (string $address): RemoteOllamaProvider => self::createWithDependencies(RemoteOllamaProvider::class, ['http' => $http, 'baseUrl' => $address, 'model' => 'm', 'timeout' => 1, 'maxRetries' => 0, 'connectTimeout' => 1]);
        $source = self::createStub(LlmConnectionSourceInterface::class);
        $source->method('connections')->willReturn($stored);

        // A command needs its constructor, which the container runs for it.
        $made = new $command();
        (new \ReflectionProperty($command, 'providers'))->setValue($made, self::createWithDependencies(LlmProviderResolver::class, [
            'providers' => LlmProviderRegistry::of(['first' => $ofSettings('http://first.test'), 'second' => $ofSettings('http://second.test')]),
            'connections' => $source,
        ]));

        return $made;
    }
}
