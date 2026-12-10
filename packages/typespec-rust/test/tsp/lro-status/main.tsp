import "@azure-tools/typespec-azure-core";
import "@typespec/http";
import "@typespec/rest";

using TypeSpec.Http;
using TypeSpec.Rest;
using Azure.Core;
using Azure.Core.Traits;

@service(#{title: "LRO status test"})
namespace LroStatusTest;

union SnapshotStatus {
  provisioning: "provisioning",
  ready: "ready",
  archived: "archived",
  failed: "failed",
  string,
}

@resource("snapshots")
model Snapshot {
  @key("id")
  id: string;
  status: SnapshotStatus;
  lastOperation?: OperationDetails;
}

model OperationDetails {
  @key("operationId")
  operationId: string;
  status: Foundations.OperationState;
  requiredDetails: string;
}

model MinimalMonitor {
  status?: Foundations.OperationState;
}

model Monitor {
  status: Foundations.OperationState;

  @pollingLocation(StatusMonitorPollingOptions<Monitor>)
  location?: ResourceLocation<Monitor>;
}

alias operations = ResourceOperations<NoClientRequestId & NoConditionalRequests & NoRepeatableRequests, Foundations.ErrorResponse>;

interface Snapshots {
  @route("/snapshots/body-monitor")
  @post
  op bodyMonitor(): Monitor | Foundations.ErrorResponse;

  @route("/snapshots/header-monitor")
  @post
  op headerMonitor(): {
    @body body: Monitor;
    @header("operation-location")
    @pollingLocation(StatusMonitorPollingOptions<Monitor>)
    pollingUrl?: string;
    @finalLocation
    @header("location")
    resultUrl?: ResourceLocation<Snapshot>;
  } | Foundations.ErrorResponse;

  get is operations.ResourceRead<Snapshot>;

  @route("/operations/{operationId}")
  @get
  op getOperation(@path operationId: string): OperationDetails;

  @route("/minimal-operations/{operationId}")
  @get
  op getMinimalOperation(@path operationId: string): MinimalMonitor;

  @route("/snapshots/minimal")
  @post
  @pollingOperation(Snapshots.getMinimalOperation)
  @createsOrReplacesResource(Snapshot)
  op minimal is Foundations.LongRunningOperation<
    {},
    MinimalMonitor,
    {},
    Foundations.ErrorResponse
  >;

  @route("/snapshots/collision")
  @put
  @pollingOperation(Snapshots.getOperation)
  @createsOrReplacesResource(Snapshot)
  op collision(
    @header("x-poller-status") pollerStatus: string,
    @header("x-is-initial") isInitial: string
  ): {
    @statusCode statusCode: 201;
    @body body: Snapshot;
    ...Foundations.LongRunningStatusLocation;
  } | Foundations.ErrorResponse;

  @route("/snapshots/async-action")
  @post
  @pollingOperation(Snapshots.getOperation)
  @createsOrReplacesResource(Snapshot)
  op asyncAction(): {
    @statusCode statusCode: 202;
    @body body: Snapshot;
    @header("azure-asyncoperation")
    @pollingLocation(StatusMonitorPollingOptions<OperationDetails>)
    monitor: string;
  } | Foundations.ErrorResponse;

  @route("/snapshots/async-monitor")
  @put
  @pollingOperation(Snapshots.getOperation)
  @createsOrReplacesResource(Snapshot)
  op asyncMonitor(): {
    @statusCode statusCode: 202;
    @body body: OperationDetails;
    @header("azure-asyncoperation")
    @pollingLocation(StatusMonitorPollingOptions<OperationDetails>)
    monitor: string;
  } | Foundations.ErrorResponse;

  @route("/snapshots/status-flow")
  @put
  @pollingOperation(Snapshots.getOperation)
  @createsOrReplacesResource(Snapshot)
  op statusFlow is Foundations.LongRunningOperation<
    {},
    Snapshot,
    {},
    Foundations.ErrorResponse
  >;

  @route("/snapshots/monitor")
  @post
  @pollingOperation(Snapshots.getOperation)
  @createsOrReplacesResource(Snapshot)
  op monitor is Foundations.LongRunningOperation<
    {},
    OperationDetails,
    {},
    Foundations.ErrorResponse
  >;

  @route("/snapshots/mixed")
  @put
  @pollingOperation(Snapshots.getOperation)
  @createsOrReplacesResource(Snapshot)
  op mixed(@header("x-is-initial") isInitial: string):
    {
      @statusCode statusCode: 201;
      @body body: Snapshot;
      ...Foundations.LongRunningStatusLocation;
    } | {
      @statusCode statusCode: 202;
      @body body: OperationDetails;
      ...Foundations.LongRunningStatusLocation;
    } | Foundations.ErrorResponse;

}
