package com.example.shop;

import java.util.ArrayList;
import java.util.List;
import java.util.*;
import static com.example.util.Strings.trim;
import static com.example.util.MathUtil.*;

/**
 * Order service. Handles orders end to end.
 */
@Deprecated(since = "1.0")
public abstract class OrderService<T extends BaseEntity> extends BaseService implements OrderHandler, Auditable {
    private static final int MAX_ITEMS = 100;
    protected List<String> tags = new ArrayList<>();
    protected java.util.Map.Entry<String, Integer> entry;
    @Inject private Repository<T> repository;

    public OrderService(Repository<T> repository) {
        super(repository);
        this.repository = repository;
    }

    /**
     * Processes an order.
     */
    public List<T> process(@NonNull String orderId, T... extra) throws IOException {
        helper(orderId);
        this.validate(orderId);
        repository.find(orderId).orElse(null);
        trim(orderId);
        new AuditEvent("processed", orderId);
        var local = 1;
        String label = (String) cache.get(orderId);
        super.toString();
        List.of(label);
        Status latest = Status.valueOf("NEW");
        if (label instanceof String text) {
            Log.info(text);
        }
        for (String tag : tags) {
            publish(tag);
        }
        return items.stream().map(item -> transform(item)).toList();
    }

    protected abstract void validate(String orderId);

    public static class Item {
        private int quantity;

        Item(int quantity) {
            this.quantity = quantity;
        }

        public int getQuantity() {
            return quantity;
        }
    }

    public enum Status {
        NEW, PAID("paid");

        Status() {}
        Status(String reason) {}
    }

    public interface OrderHandler {
        void handle(Order order);
    }

    public @interface Audited {
        String value() default "audit";
    }

    public record Summary(int count, String label) {
        public Summary {
            if (count < 0) throw new IllegalArgumentException();
        }
    }
}

interface Callback {
    void onDone();

    default void noop() {
        helper();
    }

    int LIMIT = 5;
}

record Point(int x, int y) {}

@interface Marker {
    String value();
}
