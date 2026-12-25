package ai.vectros.smoke;

import ai.vectros.VectrosApiClient;
import ai.vectros.types.ChatMessage;
import ai.vectros.types.ChatMessageRole;
import ai.vectros.types.ChatStreamEvent;
import ai.vectros.types.DocumentAskStreamEvent;
import ai.vectros.types.DocumentRequest;
import ai.vectros.types.DocumentRequestIndexMode;
import ai.vectros.types.DoneEvent;
import ai.vectros.types.RagSearch;
import ai.vectros.types.RagSearchMode;
import ai.vectros.types.RagStreamEvent;
import ai.vectros.types.ScopeRequest;
import ai.vectros.resources.inference.requests.ChatRequest;
import ai.vectros.resources.inference.requests.DocumentAskRequest;
import ai.vectros.resources.inference.requests.RagRequest;
import ai.vectros.resources.auth.requests.TokenRequest;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

/**
 * POST /v1/chat streaming inference, plus one answer each from POST /v1/rag and
 * POST /v1/documents/{id}/ask, both read to the end of the stream. Verifies the
 * streamed event sequence (content_delta+ then exactly one done, which is the last
 * event), the split-billing fields on the done payload, and scope enforcement. The Fern Java SDK exposes streaming as an Iterable of
 * discriminated-union events (Stream.fromSseWithEventDiscrimination).
 */
class ChatSmokeTest {

    private static ChatMessage msg(ChatMessageRole role, String content) {
        return ChatMessage.builder().role(role).content(content).build();
    }

    private static String joinDeltas(Iterable<ChatStreamEvent> events) {
        StringBuilder sb = new StringBuilder();
        for (ChatStreamEvent e : events) {
            if (e.isContentDelta()) sb.append(e.getContentDelta().get().getDelta());
        }
        return sb.toString();
    }

    // ANCHOR — streaming chat returns deltas then a done event with billing fields.
    @Test
    void chatStreamDeltasThenDoneWithBilling() {
        int deltas = 0, dones = 0, errors = 0;
        DoneEvent done = null;
        for (ChatStreamEvent e : Smoke.live().inference().chatInference(ChatRequest.builder()
                .messages(List.of(msg(ChatMessageRole.USER, "Say \"hello smoke test\" exactly, no more.")))
                // The default model reasons before it answers and that counts against maxTokens: leave room for the text.
                .maxTokens(512).build())) {
            if (e.isContentDelta()) deltas++;
            else if (e.isDone()) { dones++; done = e.getDone().get(); }
            else if (e.isError()) errors++;
        }
        assertTrue(deltas > 0, "expected >=1 content_delta");
        assertEquals(1, dones, "expected exactly one done event");
        assertEquals(0, errors);
        assertNotNull(done);
        assertTrue(done.getInputTokens() > 0);
        assertTrue(done.getOutputTokens() > 0);
        assertNotNull(done.getModel());
        assertTrue(done.getPlatformCreditsCharged() > 0);
    }

    @Test
    void chatSystemMessageIsHonored() {
        String marker = "SMOKE_SYS_PROBE";
        var events = collect(Smoke.live().inference().chatInference(ChatRequest.builder()
            .messages(List.of(
                msg(ChatMessageRole.SYSTEM, "Always begin your response with the literal string \"" + marker + "\"."),
                msg(ChatMessageRole.USER, "Briefly state today is a good day.")))
            // The default model reasons before it answers and that counts against maxTokens: leave room for the text.
            .maxTokens(512).build()));
        assertEquals(1, count(events, ChatStreamEvent::isDone));
        assertTrue(joinDeltas(events).contains(marker));
    }

    @Test
    void chatExplicitModelRoutes() {
        var events = collect(Smoke.live().inference().chatInference(ChatRequest.builder()
            .messages(List.of(msg(ChatMessageRole.USER, "Reply with one word: ok")))
            .model("claude-haiku-4-5").maxTokens(8).build()));
        var dones = events.stream().filter(ChatStreamEvent::isDone).toList();
        assertEquals(1, dones.size());
        assertTrue(dones.get(0).getDone().get().getModel().contains("haiku"));
    }

    @Test
    void chatWithoutInferenceScopeIs403() {
        var minted = Smoke.live().auth().mintToken(TokenRequest.builder()
            .scope(ScopeRequest.builder().allowedActions(List.of("records:r")).build()).build());
        VectrosApiClient scoped = Smoke.client(minted.getToken());
        Smoke.expectStatus(() -> {
            for (ChatStreamEvent ignored : scoped.inference().chatInference(ChatRequest.builder()
                    .messages(List.of(msg(ChatMessageRole.USER, "hi"))).maxTokens(8).build())) {
                // force the stream to open
            }
        }, 403);
    }

    @Test
    void ragRoundTrip() {
        List<RagStreamEvent> events = new ArrayList<>();
        for (RagStreamEvent e : Smoke.live().inference().ragInference(RagRequest.builder()
                .query("What is a smoke test?")
                .search(RagSearch.builder().mode(RagSearchMode.HYBRID).limit(3).build())
                // The default model reasons before it answers and that counts against maxTokens: leave room for the text.
                .maxTokens(512).build())) {
            events.add(e);
        }
        assertTrue(events.stream().noneMatch(RagStreamEvent::isError));
        // search_results is sent even when the search found nothing, and before any text
        assertEquals(1, events.stream().filter(RagStreamEvent::isSearchResults).count());
        int firstDelta = firstIndex(events, RagStreamEvent::isContentDelta);
        assertTrue(firstDelta >= 0, "RAG must stream at least one content_delta");
        assertTrue(firstIndex(events, RagStreamEvent::isSearchResults) < firstDelta);
        assertEquals(events.size() - 1, firstIndex(events, RagStreamEvent::isDone), "done is the last event, and there is one");
    }

    @Test
    void documentAskStreamsTheAnswerToItsEnd() {
        VectrosApiClient api = Smoke.live();
        String docId = api.documents().ingestDocument(DocumentRequest.builder()
            .title("Document ask " + Smoke.uniqueTag())
            .text("The Quillmere archive is opened only by its two wardens together, and every opening is written in the warden ledger.")
            .indexMode(DocumentRequestIndexMode.TEXT).build()).getId().orElseThrow();
        try {
            waitUntilIndexed(api, docId);
            List<DocumentAskStreamEvent> events = new ArrayList<>();
            for (DocumentAskStreamEvent e : api.inference().documentAsk(docId, DocumentAskRequest.builder()
                    .prompt("Who must be present to open the archive?")
                    // The default model reasons before it answers and that counts against maxTokens: leave room for the text.
                    .maxTokens(512).build())) {
                events.add(e);
            }
            assertTrue(events.stream().noneMatch(DocumentAskStreamEvent::isError));
            int context = firstIndex(events, DocumentAskStreamEvent::isDocumentContext);
            int firstDelta = firstIndex(events, DocumentAskStreamEvent::isContentDelta);
            assertTrue(context >= 0, "expected a document_context event");
            assertEquals(docId, events.get(context).getDocumentContext().get().getDocumentId());
            assertTrue(firstDelta > context, "expected content_delta events after document_context");
            assertEquals(events.size() - 1, firstIndex(events, DocumentAskStreamEvent::isDone), "done is the last event, and there is one");
        } finally {
            try {
                api.documents().deleteDocument(docId);
            } catch (RuntimeException e) {
                System.err.println("cleanup: could not delete document " + docId + ": " + e.getMessage());
            }
        }
    }

    private static void waitUntilIndexed(VectrosApiClient api, String docId) {
        String status = "";
        for (int i = 0; i < 45; i++) {
            status = api.documents().getDocument(docId).getIndexStatus().map(Object::toString).orElse("");
            if ("INDEXED".equals(status)) return;
            if ("FAILED".equals(status)) fail("document " + docId + " reached FAILED during indexing");
            Smoke.sleep(2000);
        }
        fail("document " + docId + " did not reach INDEXED in time; last status: " + status);
    }

    private static <T> int firstIndex(List<T> events, java.util.function.Predicate<T> p) {
        for (int i = 0; i < events.size(); i++) if (p.test(events.get(i))) return i;
        return -1;
    }

    private static List<ChatStreamEvent> collect(Iterable<ChatStreamEvent> it) {
        var l = new ArrayList<ChatStreamEvent>();
        for (ChatStreamEvent e : it) l.add(e);
        return l;
    }

    private static long count(List<ChatStreamEvent> events, java.util.function.Predicate<ChatStreamEvent> p) {
        return events.stream().filter(p).count();
    }
}
