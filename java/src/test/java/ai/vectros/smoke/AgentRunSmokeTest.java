package ai.vectros.smoke;

import ai.vectros.VectrosApiClient;
import ai.vectros.core.VectrosApiApiException;
import ai.vectros.resources.agents.requests.CreateRunRequest;
import ai.vectros.resources.agents.requests.DeleteAgentRequest;
import ai.vectros.types.AgentBudget;
import ai.vectros.types.AgentDefinitionRequest;
import ai.vectros.types.Run;
import ai.vectros.types.RunBudget;
import ai.vectros.types.RunCompletedEvent;
import ai.vectros.types.RunInput;
import ai.vectros.types.RunStreamEvent;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import static org.junit.jupiter.api.Assertions.*;

/**
 * POST /v1/runs through the SDK: stores an agent without tools, runs it once and reads the event stream to its end.
 *
 * The run is real and billed (one short model call, capped at 10 cents, the smallest budget a run can have), and it needs agent runs switched on by the
 * account owner, so the test is skipped unless VECTROS_SMOKE_RUNS=1. It acts with VECTROS_RUN_SMOKE_API_KEY when that
 * is set, otherwise with VECTROS_API_KEY. VECTROS_SMOKE_AGENT_MODEL picks the model. The start is sent once, whatever the answer.
 */
@EnabledIfEnvironmentVariable(named = "VECTROS_SMOKE_RUNS", matches = "1",
    disabledReason = "it makes a real, billed agent run: set VECTROS_SMOKE_RUNS=1 to run it")
class AgentRunSmokeTest {

    private static final int CAP_CENTS = 10;

    private static String envOr(String name, String fallback) {
        String v = Smoke.optEnv(name);
        return v == null ? fallback : v;
    }

    @Test
    void agentRunStreamsToItsEnd() {
        String key = envOr("VECTROS_RUN_SMOKE_API_KEY", Smoke.env("VECTROS_API_KEY"));
        VectrosApiClient api = Smoke.client(key);
        String tag = Smoke.uniqueTag();
        String agentId = api.agents().createAgent(AgentDefinitionRequest.builder()
            .model(envOr("VECTROS_SMOKE_AGENT_MODEL", "claude-haiku-5-5"))
            .name(tag + "-java-run")
            .description("Smoke test agent: answers in one word, without tools.")
            .system("Answer in one short sentence.")
            .budget(AgentBudget.builder().maxInferenceCents((long) CAP_CENTS).build())
            .build()).getId().orElseThrow();
        try {
            List<RunStreamEvent> events = new ArrayList<>();
            try {
                for (RunStreamEvent e : Smoke.sendOnceClient(key).agents().createRun(CreateRunRequest.builder()
                        .agentId(agentId)
                        .input(RunInput.builder().text("Say hello.").build())
                        .idempotencyKey(tag + "-run")
                        .budget(RunBudget.builder().maxInferenceCents(CAP_CENTS).build())
                        .readOnly(true).build())) {
                    events.add(e);
                }
            } catch (VectrosApiApiException e) {
                fail(explainRefusal(e));
            }

            assertFalse(events.isEmpty(), "the run streamed no event");
            assertTrue(events.get(0).isRunStarted(), "the first event is run.started");
            String runId = events.get(0).getRunStarted().get().getRunId();
            assertTrue(events.stream().anyMatch(RunStreamEvent::isMessageDelta), "expected at least one message.delta");
            RunStreamEvent last = events.get(events.size() - 1);
            assertTrue(last.isRunCompleted(), "the last event is run.completed, not " + last);
            assertEquals(1, events.stream().filter(e -> e.isRunCompleted() || e.isRunFailed() || e.isRunCancelled()).count());
            RunCompletedEvent completed = last.getRunCompleted().get();
            assertTrue(completed.getTerminal());
            assertEquals(runId, completed.getRunId());

            Run read = api.agents().getRun(runId);
            assertEquals("COMPLETED", read.getStatus());
            assertEquals(agentId, read.getAgentId().orElse(null));
        } finally {
            // Retire, then purge: a purge needs a retired agent.
            cleanup(agentId, () -> api.agents().deleteAgent(agentId));
            cleanup(agentId, () -> api.agents().deleteAgent(agentId, DeleteAgentRequest.builder().purge(true).build()));
        }
    }

    /** Why the start was refused, in words that say what to change. */
    private static String explainRefusal(VectrosApiApiException e) {
        String answer = "the start was refused with " + e.statusCode() + ": " + e.body();
        if (!String.valueOf(e.body()).contains("AGENT_RUNS_NOT_ENABLED")) return answer;
        return "agent runs is OFF for the account of this key: its owner switches it on in Settings, for the live or the test tenant the key "
            + "belongs to. If another account has it on, set VECTROS_RUN_SMOKE_API_KEY to a key of that one. This test does not switch it, "
            + "so it ran nothing. " + answer;
    }

    private static void cleanup(String agentId, Runnable step) {
        try {
            step.run();
        } catch (RuntimeException e) {
            System.err.println("cleanup: could not remove agent " + agentId + ": " + e.getMessage());
        }
    }
}
